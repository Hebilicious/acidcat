use std::sync::Arc;

use serde_json::{Map, Value, json};

use super::{RpcAnswer, RpcError};
use crate::facts_generated::{MCP_RESOURCE_NOT_FOUND, MCP_SKILL_NOT_FOUND, MCP_SKILLS_EXTENSION};
use crate::session::Session;
use crate::skill::ServedSkill;

fn served<C: Send + Sync + 'static>(session: &Session<C>) -> &[Arc<ServedSkill>] {
    session.application().skills(session.target())
}

pub(crate) fn serves_skills<C: Send + Sync + 'static>(session: &Session<C>) -> bool {
    !served(session).is_empty()
}

pub(crate) fn add_capabilities(capabilities: &mut Value) {
    capabilities["resources"] = json!({});
    capabilities["extensions"][MCP_SKILLS_EXTENSION] = json!({});
}

pub(crate) fn answer<C: Send + Sync + 'static>(
    session: &Session<C>,
    method: &str,
    params: &Map<String, Value>,
) -> Option<RpcAnswer> {
    let skills = served(session);
    if skills.is_empty() {
        return None;
    }
    let uri = params.get("uri");
    let result = |key: &str, value: Value| Ok(Map::from_iter([(key.to_owned(), value)]));
    Some(match method {
        "skills/list" => result("skills", skills.iter().map(|skill| entry(skill)).collect()),
        "skills/get" => match skills.iter().find(|skill| uri == Some(&json!(skill.uri))) {
            Some(skill) => result("skill", entry(skill)),
            None => Err(not_found(MCP_SKILL_NOT_FOUND, uri)),
        },
        "resources/list" => result(
            "resources",
            skills.iter().flat_map(|skill| resources(skill)).collect(),
        ),
        "resources/read" => {
            let file = skills
                .iter()
                .flat_map(|skill| &skill.files)
                .find(|file| uri == Some(&json!(file.uri)));
            match file {
                Some(file) => {
                    let (member, bytes) = file.content.member();
                    let mut content = json!({ "uri": file.uri, "mimeType": file.mime_type });
                    content[member] = bytes;
                    result("contents", json!([content]))
                }
                None => Err(not_found(MCP_RESOURCE_NOT_FOUND, uri)),
            }
        }
        _ => return None,
    })
}

fn not_found(template: &str, uri: Option<&Value>) -> RpcError {
    let uri = match uri {
        Some(Value::String(uri)) => uri.clone(),
        other => other.unwrap_or(&Value::Null).to_string(),
    };
    RpcError::invalid_params(template.replace("{uri}", &uri))
}

fn entry(skill: &ServedSkill) -> Value {
    let resources: Vec<Value> = skill
        .files
        .iter()
        .map(|file| json!({ "uri": file.uri, "digest": file.digest, "size": file.size }))
        .collect();
    json!({ "uri": skill.uri, "frontmatter": skill.frontmatter, "resources": resources })
}

fn resources(skill: &ServedSkill) -> Vec<Value> {
    skill
        .files
        .iter()
        .map(|file| {
            if file.uri == skill.uri {
                json!({ "uri": file.uri, "name": skill.name, "description": skill.description(), "mimeType": file.mime_type, "size": file.size })
            } else {
                json!({ "uri": file.uri, "name": file.path, "mimeType": file.mime_type, "size": file.size })
            }
        })
        .collect()
}
