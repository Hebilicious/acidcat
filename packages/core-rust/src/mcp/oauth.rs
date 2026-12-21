use std::collections::{HashMap, HashSet};

use http::{HeaderValue, Method, Request, Response, header};
use serde_json::{Value, json};
use url::Url;

use crate::facts_generated::{MCP_OAUTH_PATH, PUBLIC_ACCESS};
use crate::remote::{ResponseBody, empty_response, json_response};

#[derive(Clone)]
pub struct OAuth {
    pub resource: String,
    pub authorization_servers: Vec<String>,
}

pub(super) struct Discovery {
    path: String,
    metadata: Value,
    challenge: String,
    scopes: HashMap<String, String>,
}

fn https(value: &str) -> Url {
    let url = Url::parse(value).expect("absolute HTTPS URL");
    assert!(
        url.scheme() == "https"
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none(),
        "give an HTTPS URL without credentials, query or fragment"
    );
    url
}

fn collect<'a>(access: &'a Value, names: &mut HashSet<&'a str>) -> bool {
    if let Some(name) = access.as_str() {
        if name != PUBLIC_ACCESS {
            names.insert(name);
        }
        return false;
    }
    let mut alternatives = access.get("any").is_some();
    if let Some(children) = access
        .get("all")
        .or_else(|| access.get("any"))
        .and_then(Value::as_array)
    {
        for child in children {
            alternatives |= collect(child, names);
        }
    }
    alternatives
}

impl Discovery {
    pub(super) fn new(config: &OAuth, catalog: &Value) -> Self {
        let url = https(&config.resource);
        assert!(
            !config.authorization_servers.is_empty(),
            "give at least one authorization server"
        );
        for issuer in &config.authorization_servers {
            https(issuer);
        }
        let path = format!(
            "{}{}",
            MCP_OAUTH_PATH,
            url.path().strip_suffix('/').unwrap_or(url.path())
        );
        let challenge = format!(
            "Bearer resource_metadata=\"{}{path}\"",
            url.origin().ascii_serialization()
        );
        let mut metadata = json!({"resource":config.resource,"authorization_servers":config.authorization_servers});
        let mut scopes = HashMap::new();
        let mut used = HashSet::new();
        let ordered = |names: &HashSet<&str>| {
            catalog["scopes"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .filter(|name| names.contains(name))
                .collect::<Vec<_>>()
        };
        for section in ["capabilities", "events"] {
            for (id, operation) in catalog[section].as_object().into_iter().flatten() {
                let mut names = HashSet::new();
                if !collect(&operation["access"], &mut names) && !names.is_empty() {
                    let key = if section == "capabilities" {
                        super::tool_name(id)
                    } else {
                        id.clone()
                    };
                    scopes.insert(key, ordered(&names).join(" "));
                }
                used.extend(names);
            }
        }
        let supported = ordered(&used);
        assert!(
            supported.iter().all(|s| !s.is_empty()
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b))),
            "invalid OAuth scope"
        );
        if !supported.is_empty() {
            metadata["scopes_supported"] = json!(supported);
        }
        Self {
            path,
            metadata,
            challenge,
            scopes,
        }
    }

    pub(super) fn serve<B>(&self, request: &Request<B>) -> Option<Response<ResponseBody>> {
        let path = request.uri().path();
        if path != MCP_OAUTH_PATH && path != self.path {
            return None;
        }
        let mut response = match *request.method() {
            Method::GET => json_response(200, &self.metadata),
            Method::OPTIONS => empty_response(204),
            _ => empty_response(405),
        };
        let headers = response.headers_mut();
        headers.insert(
            header::ACCESS_CONTROL_ALLOW_ORIGIN,
            HeaderValue::from_static("*"),
        );
        headers.insert(
            header::ACCESS_CONTROL_ALLOW_METHODS,
            HeaderValue::from_static("GET"),
        );
        headers.insert(
            header::ACCESS_CONTROL_ALLOW_HEADERS,
            HeaderValue::from_static("Content-Type"),
        );
        Some(response)
    }

    pub(super) fn challenge(&self, name: Option<&str>) -> HeaderValue {
        let mut value = self.challenge.clone();
        if let Some(scope) = name
            .and_then(|id| self.scopes.get(id))
            .filter(|s| !s.is_empty())
        {
            value.push_str(&format!(", scope=\"{scope}\""));
        }
        HeaderValue::from_str(&value).expect("validated URL and scopes")
    }
}
