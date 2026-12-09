use std::collections::BTreeMap;
use std::path::Path;
use std::sync::LazyLock;

#[cfg(feature = "native")]
use base64::Engine;
#[cfg(feature = "native")]
use base64::engine::general_purpose::STANDARD;
use regex::Regex;
#[cfg(any(feature = "native", test))]
use saphyr::{LoadableYamlNode, Scalar, Yaml};
#[cfg(any(feature = "native", test))]
use serde_json::Number;
use serde_json::{Map, Value};
#[cfg(feature = "native")]
use sha2::{Digest, Sha256};

#[cfg(feature = "native")]
use crate::facts_generated::{
    MCP_SKILL_BINARY_MEDIA_TYPE, MCP_SKILL_FILE, MCP_SKILL_MARKDOWN_MEDIA_TYPE,
    MCP_SKILL_MAX_BYTES, MCP_SKILL_MAX_FILES, MCP_SKILL_SCHEME, MCP_SKILL_TEXT_MEDIA_TYPE,
};
use crate::facts_generated::{MCP_SKILL_NAME_MAX_LENGTH, MCP_SKILL_NAME_PATTERN, skill_messages};
use crate::filled;

static SKILL_NAME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(MCP_SKILL_NAME_PATTERN).expect("the model gives a valid pattern"));

/// A skill of the application: its name, and its files, each by its path from the directory of the skill, with `/`
/// between the segments. A target names the skills that its MCP server serves in `options.mcp.skills`.
#[derive(Clone, Debug)]
pub struct Skill {
    pub(crate) name: String,
    files: BTreeMap<String, Vec<u8>>,
    frontmatter: Option<Map<String, Value>>,
}

impl Skill {
    pub fn new(name: impl Into<String>) -> Self {
        Skill {
            name: name.into(),
            files: BTreeMap::new(),
            frontmatter: None,
        }
    }

    /// A file of the skill. A second file with the same path replaces the first.
    pub fn file(mut self, path: impl Into<String>, bytes: impl Into<Vec<u8>>) -> Self {
        self.files.insert(path.into(), bytes.into());
        self
    }

    /// Pre-parsed frontmatter for `SKILL.md`, skipping YAML parsing at run time.
    pub fn frontmatter(mut self, frontmatter: Map<String, Value>) -> Self {
        self.frontmatter = Some(frontmatter);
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
    name.len() <= MCP_SKILL_NAME_MAX_LENGTH && SKILL_NAME.is_match(name)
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
    let problem = |template: &str, name: &str| {
        filled(
            template,
            &[
                ("where", &place),
                ("name", name),
                ("maxLength", &MCP_SKILL_NAME_MAX_LENGTH.to_string()),
            ],
        )
    };
    let Some(mcp) = mcp.as_object() else {
        problems.push(problem(skill_messages::OPTIONS_NOT_OBJECT, ""));
        return Vec::new();
    };
    if !surfaces.iter().any(|surface| surface == "mcp") {
        problems.push(problem(skill_messages::NO_MCP_SURFACE, ""));
    }
    let Some(listed) = mcp.get("skills") else {
        return Vec::new();
    };
    let Some(listed) = listed.as_array() else {
        problems.push(problem(skill_messages::SKILLS_NOT_LIST, ""));
        return Vec::new();
    };
    let mut skills: Vec<String> = Vec::new();
    for skill in listed {
        match skill.as_str() {
            Some(skill) if is_skill_name(skill) => {
                if skills.iter().any(|seen| seen == skill) {
                    problems.push(problem(skill_messages::SKILL_TWICE, skill));
                } else {
                    skills.push(skill.to_owned());
                }
            }
            _ => problems.push(problem(skill_messages::BAD_NAME, &skill.to_string())),
        }
    }
    skills
}

#[cfg(feature = "native")]
pub(crate) struct SkillFile {
    pub(crate) path: String,
    pub(crate) uri: String,
    pub(crate) size: usize,
    pub(crate) digest: String,
    pub(crate) mime_type: &'static str,
    pub(crate) content: FileContent,
}

#[cfg(feature = "native")]
pub(crate) enum FileContent {
    Text(String),
    Blob(Vec<u8>),
}

#[cfg(feature = "native")]
impl FileContent {
    pub(crate) fn member(&self) -> (&'static str, Value) {
        match self {
            FileContent::Text(text) => ("text", Value::String(text.clone())),
            FileContent::Blob(bytes) => ("blob", Value::String(STANDARD.encode(bytes))),
        }
    }
}

#[cfg(feature = "native")]
pub(crate) struct ServedSkill {
    pub(crate) name: String,
    pub(crate) uri: String,
    pub(crate) frontmatter: Map<String, Value>,
    pub(crate) files: Vec<SkillFile>,
}

#[cfg(feature = "native")]
pub(crate) fn skill_uri(name: &str, path: &str) -> String {
    format!("{MCP_SKILL_SCHEME}://{name}/{path}")
}

#[cfg(feature = "native")]
impl ServedSkill {
    pub(crate) fn description(&self) -> &Value {
        &self.frontmatter["description"]
    }
}

#[cfg(feature = "native")]
pub(crate) fn served_skill(name: &str, given: Option<&Skill>) -> Result<ServedSkill, String> {
    let files = match given {
        Some(skill) if !skill.files.is_empty() => &skill.files,
        _ => return Err(skill_messages::NO_FILES.into()),
    };
    if files.len() > MCP_SKILL_MAX_FILES {
        return Err(filled(
            skill_messages::TOO_MANY_FILES,
            &[
                ("count", &files.len().to_string()),
                ("most", &MCP_SKILL_MAX_FILES.to_string()),
            ],
        ));
    }
    if let Some(problem) = files.keys().find_map(|path| path_problem(path)) {
        return Err(problem);
    }
    let size: usize = files.values().map(Vec::len).sum();
    if size > MCP_SKILL_MAX_BYTES {
        return Err(filled(
            skill_messages::TOO_MANY_BYTES,
            &[
                ("size", &size.to_string()),
                ("most", &MCP_SKILL_MAX_BYTES.to_string()),
            ],
        ));
    }
    let Some(skill_md) = files.get(MCP_SKILL_FILE) else {
        return Err(skill_messages::NO_SKILL_FILE.into());
    };
    let frontmatter = match given.and_then(|skill| skill.frontmatter.as_ref()) {
        Some(given) => validate_frontmatter(given.clone())?,
        None => frontmatter(std::str::from_utf8(skill_md).ok())?,
    };
    if frontmatter["name"] != name {
        return Err(filled(
            skill_messages::OTHER_NAME,
            &[("name", &frontmatter["name"].to_string())],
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
        uri: skill_uri(name, MCP_SKILL_FILE),
        frontmatter,
        files,
    })
}

#[cfg(feature = "native")]
fn path_problem(path: &str) -> Option<String> {
    let bad = path.split('/').find(|segment| {
        segment.is_empty() || *segment == "." || *segment == ".." || segment.contains('\\')
    })?;
    Some(filled(
        skill_messages::BAD_PATH,
        &[
            ("path", &Value::from(path).to_string()),
            ("segment", &Value::from(bad).to_string()),
        ],
    ))
}

#[cfg(feature = "native")]
fn media_type(path: &str, utf8: bool) -> &'static str {
    if path.ends_with(".md") {
        MCP_SKILL_MARKDOWN_MEDIA_TYPE
    } else if utf8 {
        MCP_SKILL_TEXT_MEDIA_TYPE
    } else {
        MCP_SKILL_BINARY_MEDIA_TYPE
    }
}

#[cfg(any(feature = "native", test))]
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

#[cfg(any(feature = "native", test))]
fn frontmatter(text: Option<&str>) -> Result<Map<String, Value>, String> {
    let Some(yaml) = text.and_then(frontmatter_text) else {
        return Err(skill_messages::NO_FRONTMATTER.into());
    };
    let documents = Yaml::load_from_str(yaml)
        .map_err(|error| filled(skill_messages::BAD_YAML, &[("error", &error.to_string())]))?;
    let mapping = match documents.as_slice() {
        [document] => json_of(document),
        _ => None,
    };
    let Some(Value::Object(mapping)) = mapping else {
        return Err(skill_messages::NOT_JSON_MAPPING.into());
    };
    validate_frontmatter(mapping)
}

#[cfg(any(feature = "native", test))]
fn validate_frontmatter(mapping: Map<String, Value>) -> Result<Map<String, Value>, String> {
    if !mapping.get("name").is_some_and(Value::is_string)
        || !mapping.get("description").is_some_and(Value::is_string)
    {
        return Err(skill_messages::NO_NAME_OR_DESCRIPTION.into());
    }
    Ok(mapping)
}

#[cfg(any(feature = "native", test))]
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
