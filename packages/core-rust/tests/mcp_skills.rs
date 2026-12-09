use std::path::Path;
use std::sync::Arc;

use acid_cat_core::mcp::{McpOptions, McpStdioOptions, McpSurface, PROTOCOL_VERSION, run_stdio};
use acid_cat_core::remote::{request_body, serve};
use acid_cat_core::{App, Application, Capability, Outcome, Session, Skill, Target};
use futures::FutureExt;
use http_body_util::{BodyExt, Full};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

const SKILL_MD: &str = "---\nname: guide\ndescription: How to use the tools.\n---\n# Guide\n";

fn app(skills: &[&str], given: Option<Skill>) -> Result<Arc<Application<()>>, Vec<String>> {
    let target = Target {
        surfaces: vec!["mcp".into()],
        options: (!skills.is_empty()).then(|| json!({ "mcp": { "skills": skills } })),
        ..Target::default()
    };
    let app = App::new().target_with("mcp", target);
    given.into_iter().fold(app, App::skill).build()
}

fn surface(app: Arc<Application<()>>) -> McpSurface<()> {
    McpSurface::new(app, Arc::new(()), McpOptions::new("skills", "0.0.0"))
}

async fn rpc(surface: &McpSurface<()>, method: &str, params: Value) -> Value {
    let meta = json!({ "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION });
    let mut request = http::Request::post("/")
        .header("content-type", "application/json")
        .header("accept", "application/json, text/event-stream")
        .header("mcp-protocol-version", PROTOCOL_VERSION)
        .header("mcp-method", method);
    if let Some(uri) = params["uri"].as_str() {
        request = request.header("mcp-name", uri);
    }
    let mut params = params;
    params["_meta"] = meta;
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
    let request = request
        .body(Full::new(bytes::Bytes::from(body.to_string())))
        .expect("a request");
    let response = surface.handle(request_body(request)).await;
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("the body")
        .to_bytes();
    let answer: Value = serde_json::from_slice(&bytes).expect("JSON");
    answer["result"].clone()
}

#[tokio::test]
async fn skills_are_validated_when_serving_an_mcp_target_not_during_app_build() {
    let app = App::new()
        .target("cli", ["cli"])
        .target("mcp-plain", ["mcp"])
        .target_with(
            "mcp",
            Target {
                surfaces: vec!["mcp".into()],
                options: Some(json!({ "mcp": { "skills": ["guide"] } })),
                ..Target::default()
            },
        )
        .capability(
            Capability::new("test.ping", "Ping.")
                .audience(["cli", "mcp-plain", "mcp"])
                .run(|(): (), _| async move { Ok(()) }),
        )
        .build()
        .expect("multi-target app with unserved mcp skills builds");

    let session = Session::open(&app, "cli", Arc::new(()));
    let outcome = session
        .invoke("test.ping", json!({}), &CancellationToken::new())
        .await;
    assert!(matches!(outcome, Outcome::Value(_)), "{outcome:?}");

    let mut plain_options = McpOptions::new("skills", "0.0.0");
    plain_options.target = "mcp-plain".into();
    let plain_surface = McpSurface::new(app.clone(), Arc::new(()), plain_options);
    plain_surface.close().await;

    let want = "the skill guide of the target mcp: the application gives no files for it";
    let http_panic = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        McpSurface::new(
            app.clone(),
            Arc::new(()),
            McpOptions::new("skills", "0.0.0"),
        )
    }))
    .err()
    .and_then(|payload| {
        payload
            .downcast_ref::<String>()
            .cloned()
            .or_else(|| payload.downcast_ref::<&str>().map(|s| (*s).to_owned()))
    });
    assert_eq!(http_panic.as_deref(), Some(want));

    let stdio_panic = std::panic::AssertUnwindSafe(run_stdio(
        app,
        Arc::new(()),
        McpStdioOptions::new("skills", "0.0.0"),
        tokio::io::empty(),
        tokio::io::sink(),
    ))
    .catch_unwind()
    .await
    .err()
    .and_then(|payload| {
        payload
            .downcast_ref::<String>()
            .cloned()
            .or_else(|| payload.downcast_ref::<&str>().map(|s| (*s).to_owned()))
    });
    assert_eq!(stdio_panic.as_deref(), Some(want));
}

#[tokio::test]
async fn a_change_to_a_file_of_a_skill_changes_its_digest_and_what_resources_read_gives() {
    let read = |notes: &'static str| async move {
        let skill = Skill::new("guide")
            .file("SKILL.md", SKILL_MD)
            .file("notes.txt", notes);
        let surface = surface(app(&["guide"], Some(skill)).expect("the application builds"));
        let listed = rpc(&surface, "skills/list", json!({})).await;
        let digest = listed["skills"][0]["resources"]
            .as_array()
            .and_then(|resources| {
                resources
                    .iter()
                    .find(|resource| resource["uri"] == "skill://guide/notes.txt")
            })
            .map(|resource| resource["digest"].clone());
        let contents = rpc(
            &surface,
            "resources/read",
            json!({ "uri": "skill://guide/notes.txt" }),
        )
        .await;
        (digest, contents["contents"][0]["text"].clone())
    };
    let (before, before_text) = read("Call the tools in order.").await;
    let (after, after_text) = read("Call the tools in any order.").await;
    assert_eq!(
        [before_text, after_text],
        [
            json!("Call the tools in order."),
            json!("Call the tools in any order.")
        ]
    );
    let before = before.and_then(|digest| digest.as_str().map(str::to_owned));
    assert!(
        before
            .as_ref()
            .is_some_and(|digest| digest.len() == 71 && digest.starts_with("sha256:")),
        "{before:?}"
    );
    assert_ne!(
        before,
        after.and_then(|digest| digest.as_str().map(str::to_owned))
    );
}

#[tokio::test]
async fn the_mcp_server_of_a_target_with_no_skill_declares_no_skills_and_passes_the_skill_checks_of_acid_cat_conform()
 {
    let skill = Skill::new("guide").file("SKILL.md", SKILL_MD);
    let app = app(&[], Some(skill)).expect("the application builds");
    let catalog = app.render_catalog();
    let routes: acid_cat_core::remote::Routes = vec![("/mcp".into(), Arc::new(surface(app)) as _)];
    let served = serve("127.0.0.1:0".parse().expect("an address"), routes)
        .await
        .expect("the server starts");
    let url = format!("{}/mcp", served.url());
    let checks = tokio::task::spawn_blocking(move || check_mcp_skills(&url, &catalog, "mcp"))
        .await
        .expect("the checks run");
    served.close().await;
    let checks = checks.as_array().cloned().unwrap_or_default();
    assert_eq!(checks.len(), 1, "{checks:#?}");
    assert!(
        checks.iter().all(|check| check["passed"] == true),
        "{checks:#?}"
    );
}

#[tokio::test]
async fn a_skill_with_pre_parsed_frontmatter_serves_without_yaml_frontmatter_and_checks_fields() {
    let mut fm = serde_json::Map::new();
    fm.insert("name".into(), json!("guide"));
    fm.insert("description".into(), json!("How to use the tools."));
    let skill = Skill::new("guide")
        .file("SKILL.md", "# Guide without YAML frontmatter\n")
        .frontmatter(fm);
    let surface = surface(app(&["guide"], Some(skill)).expect("the application builds"));
    let listed = rpc(&surface, "skills/list", json!({})).await;
    assert_eq!(listed["skills"][0]["frontmatter"]["name"], json!("guide"));
    assert_eq!(
        listed["skills"][0]["frontmatter"]["description"],
        json!("How to use the tools.")
    );

    let bad = Skill::new("guide")
        .file("SKILL.md", "# Guide\n")
        .frontmatter(serde_json::Map::new());
    let bad_app = app(&["guide"], Some(bad)).expect("bad skill defers validation to MCP startup");
    assert!(
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            McpSurface::new(bad_app, Arc::new(()), McpOptions::new("skills", "0.0.0"))
        }))
        .is_err()
    );
}

#[tokio::test]
async fn skills_get_without_uri_returns_invalid_params_with_clean_message() {
    let skill = Skill::new("guide").file("SKILL.md", SKILL_MD);
    let surface = surface(app(&["guide"], Some(skill)).expect("the application builds"));
    let meta = json!({ "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION });
    let body =
        json!({ "jsonrpc": "2.0", "id": 1, "method": "skills/get", "params": { "_meta": meta } });
    let request = http::Request::post("/")
        .header("content-type", "application/json")
        .header("accept", "application/json, text/event-stream")
        .header("mcp-protocol-version", PROTOCOL_VERSION)
        .header("mcp-method", "skills/get")
        .body(Full::new(bytes::Bytes::from(body.to_string())))
        .expect("a request");
    let response = surface.handle(request_body(request)).await;
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("the body")
        .to_bytes();
    let answer: Value = serde_json::from_slice(&bytes).expect("JSON");
    assert_eq!(answer["error"]["code"], json!(-32602));
    assert_eq!(
        answer["error"]["message"],
        json!("Missing required string parameter uri")
    );
}

fn check_mcp_skills(url: &str, catalog: &str, target: &str) -> Value {
    let output = std::process::Command::new("node")
        .args(["test-support/check-mcp-skills.ts", url, catalog, target])
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."))
        .output()
        .expect("node runs");
    serde_json::from_slice(&output.stdout).unwrap_or_else(|error| {
        panic!(
            "checkMcpSkills writes no JSON ({error}):\n{}",
            String::from_utf8_lossy(&output.stderr)
        )
    })
}
