use std::collections::BTreeMap;
use std::path::Path;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use saphyr::{LoadableYamlNode, Scalar, Yaml};
use serde_json::{Map, Number, Value};
use sha2::{Digest, Sha256};

use crate::facts_generated::{MCP_SKILL_MAX_BYTES, MCP_SKILL_MAX_FILES};

const SKILL_FILE: &str = "SKILL.md";
const SKILL_NAME_MAX_LENGTH: usize = 64;

/// A skill of the application: its name, and its files, each by its path from the directory of the skill, with `/`
/// between the segments. A target names the skills that its MCP server serves in `options.mcp.skills`.
#[derive(Clone, Debug)]
pub struct Skill {
    pub(crate) name: String,
    files: BTreeMap<String, Vec<u8>>,
}

impl Skill {
    pub fn new(name: impl Into<String>) -> Self {
        Skill {
            name: name.into(),
            files: BTreeMap::new(),
        }
    }

    /// A file of the skill. A second file with the same path replaces the first.
    pub fn file(mut self, path: impl Into<String>, bytes: impl Into<Vec<u8>>) -> Self {
        self.files.insert(path.into(), bytes.into());
        self
    }

    /// The skill whose files are the files below a directory. Symbolic links are not files of the skill.
    ///
    /// # Errors
    ///
    /// If a file or a directory cannot be read, or a path below the directory is not UTF-8.
    pub fn read_dir(name: impl Into<String>, directory: impl AsRef<Path>) -> std::io::Result<Self> {
        let mut skill = Skill::new(name);
        let mut pending = vec![(directory.as_ref().to_path_buf(), String::new())];
        while let Some((directory, prefix)) = pending.pop() {
            for entry in std::fs::read_dir(&directory)? {
                let entry = entry?;
                let name = entry.file_name().into_string().map_err(|name| {
                    std::io::Error::new(
                        std::io::ErrorKind::InvalidData,
                        format!("the file name {name:?} is not UTF-8"),
                    )
                })?;
                let path = format!("{prefix}{name}");
                let kind = entry.file_type()?;
                if kind.is_dir() {
                    pending.push((entry.path(), format!("{path}/")));
                } else if kind.is_file() {
                    skill = skill.file(path, std::fs::read(entry.path())?);
                }
            }
        }
        Ok(skill)
    }
}

pub(crate) fn is_skill_name(name: &str) -> bool {
    name.len() <= SKILL_NAME_MAX_LENGTH
        && name.split('-').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
        })
}

pub(crate) fn target_skills(
    name: &str,
    surfaces: &[String],
    options: Option<&Value>,
    problems: &mut Vec<String>,
) -> Vec<String> {
    let Some(mcp) = options.and_then(|options| options.get("mcp")) else {
        return Vec::new();
    };
    let place = format!("target {name}");
    let Some(mcp) = mcp.as_object() else {
        problems.push(format!("{place}: options.mcp must be an object"));
        return Vec::new();
    };
    if !surfaces.iter().any(|surface| surface == "mcp") {
        problems.push(format!("{place}: has options.mcp, but not the surface mcp"));
    }
    let Some(listed) = mcp.get("skills") else {
        return Vec::new();
    };
    let Some(listed) = listed.as_array() else {
        problems.push(format!(
            "{place}: options.mcp.skills must be a list of skill names"
        ));
        return Vec::new();
    };
    let mut skills: Vec<String> = Vec::new();
    for skill in listed {
        match skill.as_str() {
            Some(skill) if is_skill_name(skill) => {
                if skills.iter().any(|seen| seen == skill) {
                    problems.push(format!("{place}: the skill {skill} is in options.mcp.skills two times"));
                } else {
                    skills.push(skill.to_owned());
                }
            }
            _ => problems.push(format!(
                "{place}: the skill name {skill} must have 1 to {SKILL_NAME_MAX_LENGTH} characters, with the letters a-z, the digits 0-9 and single hyphens between them"
            )),
        }
    }
    skills
}

pub(crate) struct SkillFile {
    pub(crate) path: String,
    pub(crate) uri: String,
    pub(crate) size: usize,
    pub(crate) digest: String,
    pub(crate) mime_type: &'static str,
    pub(crate) content: FileContent,
}

pub(crate) enum FileContent {
    Text(String),
    Blob(Vec<u8>),
}

impl FileContent {
    pub(crate) fn member(&self) -> (&'static str, Value) {
        match self {
            FileContent::Text(text) => ("text", Value::String(text.clone())),
            FileContent::Blob(bytes) => ("blob", Value::String(STANDARD.encode(bytes))),
        }
    }
}

pub(crate) struct ServedSkill {
    pub(crate) name: String,
    pub(crate) uri: String,
    pub(crate) frontmatter: Map<String, Value>,
    pub(crate) files: Vec<SkillFile>,
}

pub(crate) fn skill_uri(name: &str, path: &str) -> String {
    format!("skill://{name}/{path}")
}

impl ServedSkill {
    pub(crate) fn description(&self) -> &Value {
        &self.frontmatter["description"]
    }
}

pub(crate) fn served_skill(name: &str, given: Option<&Skill>) -> Result<ServedSkill, String> {
    let files = match given {
        Some(skill) if !skill.files.is_empty() => &skill.files,
        _ => return Err("the application gives no files for it".into()),
    };
    if files.len() > MCP_SKILL_MAX_FILES {
        return Err(format!(
            "it has {} files, more than {MCP_SKILL_MAX_FILES}",
            files.len()
        ));
    }
    if let Some(problem) = files.keys().find_map(|path| path_problem(path)) {
        return Err(problem);
    }
    let size: usize = files.values().map(Vec::len).sum();
    if size > MCP_SKILL_MAX_BYTES {
        return Err(format!(
            "its files have {size} bytes, more than {MCP_SKILL_MAX_BYTES}"
        ));
    }
    let Some(skill_md) = files.get(SKILL_FILE) else {
        return Err(format!("it has no file {SKILL_FILE}"));
    };
    let frontmatter = frontmatter(std::str::from_utf8(skill_md).ok())?;
    if frontmatter["name"] != name {
        return Err(format!(
            "the name in the frontmatter of its SKILL.md is {}, not the name of the skill",
            frontmatter["name"]
        ));
    }
    let files = files
        .iter()
        .map(|(path, bytes)| {
            let content = match String::from_utf8(bytes.clone()) {
                Ok(text) => FileContent::Text(text),
                Err(_) => FileContent::Blob(bytes.clone()),
            };
            SkillFile {
                uri: skill_uri(name, path),
                size: bytes.len(),
                digest: format!("sha256:{:x}", Sha256::digest(bytes)),
                mime_type: media_type(path, matches!(content, FileContent::Text(_))),
                content,
                path: path.clone(),
            }
        })
        .collect();
    Ok(ServedSkill {
        name: name.to_owned(),
        uri: skill_uri(name, SKILL_FILE),
        frontmatter,
        files,
    })
}

fn path_problem(path: &str) -> Option<String> {
    let bad = path.split('/').find(|segment| {
        segment.is_empty() || *segment == "." || *segment == ".." || segment.contains('\\')
    })?;
    Some(format!(
        "the path {path:?} has the segment {bad:?}. Each segment between the / characters is not empty, . or .., and has no \\"
    ))
}

fn media_type(path: &str, utf8: bool) -> &'static str {
    if path.ends_with(".md") {
        "text/markdown"
    } else if utf8 {
        "text/plain"
    } else {
        "application/octet-stream"
    }
}

fn frontmatter_text(text: &str) -> Option<&str> {
    let rest = text
        .strip_prefix("---\n")
        .or_else(|| text.strip_prefix("---\r\n"))?;
    let mut start = 0;
    for line in rest.split_inclusive('\n') {
        let bare = line.strip_suffix('\n').unwrap_or(line);
        if bare.strip_suffix('\r').unwrap_or(bare) == "---" {
            return Some(&rest[..start]);
        }
        start += line.len();
    }
    None
}

fn frontmatter(text: Option<&str>) -> Result<Map<String, Value>, String> {
    let Some(yaml) = text.and_then(frontmatter_text) else {
        return Err(
            "its SKILL.md does not start with YAML frontmatter between two lines ---".into(),
        );
    };
    let documents = Yaml::load_from_str(yaml)
        .map_err(|error| format!("the frontmatter of its SKILL.md is not valid YAML: {error}"))?;
    let mapping = match documents.as_slice() {
        [document] => json_of(document),
        _ => None,
    };
    let Some(Value::Object(mapping)) = mapping else {
        return Err("the frontmatter of its SKILL.md is not a mapping of JSON values".into());
    };
    if !mapping.get("name").is_some_and(Value::is_string)
        || !mapping.get("description").is_some_and(Value::is_string)
    {
        return Err(
            "the frontmatter of its SKILL.md does not have a string name and a string description"
                .into(),
        );
    }
    Ok(mapping)
}

fn json_of(node: &Yaml) -> Option<Value> {
    match node {
        Yaml::Value(Scalar::Null) => Some(Value::Null),
        Yaml::Value(Scalar::Boolean(flag)) => Some(Value::Bool(*flag)),
        Yaml::Value(Scalar::Integer(number)) => Some(Value::from(*number)),
        Yaml::Value(Scalar::FloatingPoint(number)) => {
            Number::from_f64(number.into_inner()).map(Value::Number)
        }
        Yaml::Value(Scalar::String(text)) => Some(Value::String(text.to_string())),
        Yaml::Sequence(items) => items
            .iter()
            .map(json_of)
            .collect::<Option<_>>()
            .map(Value::Array),
        Yaml::Mapping(entries) => entries
            .iter()
            .map(|(key, value)| match key {
                Yaml::Value(Scalar::String(key)) => Some((key.to_string(), json_of(value)?)),
                _ => None,
            })
            .collect::<Option<_>>()
            .map(Value::Object),
        Yaml::Tagged(_, inner) => json_of(inner),
        Yaml::Representation(..) | Yaml::Alias(_) | Yaml::BadValue => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_frontmatter_follows_the_core_schema_of_yaml_1_2() {
        let text = "---\nname: guide\ndescription: The guide.\nyes: yes\noctal: 0o17\nquoted: \"true\"\nlist: [1, 2.5, ~]\n---\n# Guide\n";
        let parsed = frontmatter(Some(text)).expect("a frontmatter");
        assert_eq!(
            Value::Object(parsed),
            serde_json::json!({ "name": "guide", "description": "The guide.", "yes": "yes", "octal": 15, "quoted": "true", "list": [1, 2.5, null] })
        );
        assert!(frontmatter_text("# No frontmatter\n").is_none());
        assert!(frontmatter(Some("---\nname: [\n---\n")).is_err());
    }
}
