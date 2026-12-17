use std::sync::Arc;

use acid_cat_core::capnp::{
    CapnpMode, DialOptions, ServeOptions, Server, ServerOptions, dial, serve,
    tls_client_config_tls13, tls_server_config_tls13,
};
use acid_cat_core::{App, Capability, Outcome};
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::json;

#[derive(Serialize, JsonSchema)]
struct DoneOutput {
    done: String,
}

fn test_tls_certs() -> (String, String, String) {
    let dir = std::env::temp_dir().join(format!("acid-cat-capnp-tls-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).expect("temp dir");
    let ca_key = dir.join("ca.key");
    let ca_cert = dir.join("ca.pem");
    let leaf_key = dir.join("leaf.key");
    let leaf_csr = dir.join("leaf.csr");
    let leaf_cert = dir.join("leaf.pem");
    let ext_cfg = dir.join("ext.cnf");
    std::fs::write(
        &ext_cfg,
        "basicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:localhost,IP:127.0.0.1\n",
    )
    .expect("ext cfg");

    let run = |args: &[&str]| {
        let status = std::process::Command::new("openssl")
            .args(args)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .expect("openssl runs");
        assert!(status.success(), "openssl failed: {args:?}");
    };
    run(&[
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=AcidCat Test CA",
        "-addext",
        "basicConstraints=critical,CA:TRUE",
        "-addext",
        "keyUsage=critical,keyCertSign,cRLSign",
        "-keyout",
        ca_key.to_str().unwrap(),
        "-out",
        ca_cert.to_str().unwrap(),
    ]);
    run(&[
        "req",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-subj",
        "/CN=localhost",
        "-keyout",
        leaf_key.to_str().unwrap(),
        "-out",
        leaf_csr.to_str().unwrap(),
    ]);
    run(&[
        "x509",
        "-req",
        "-in",
        leaf_csr.to_str().unwrap(),
        "-CA",
        ca_cert.to_str().unwrap(),
        "-CAkey",
        ca_key.to_str().unwrap(),
        "-CAcreateserial",
        "-days",
        "1",
        "-extfile",
        ext_cfg.to_str().unwrap(),
        "-out",
        leaf_cert.to_str().unwrap(),
    ]);
    let ca_pem = std::fs::read_to_string(&ca_cert).expect("ca PEM");
    let cert_pem = std::fs::read_to_string(&leaf_cert).expect("cert PEM");
    let key_pem = std::fs::read_to_string(&leaf_key).expect("key PEM");
    let _ = std::fs::remove_dir_all(&dir);
    (ca_pem, cert_pem, key_pem)
}

#[tokio::test]
async fn capnp_tls13_roundtrip_and_rejects_tls12() {
    let (ca_pem, cert_pem, key_pem) = test_tls_certs();
    for (zstd, zstd_stream) in [(false, false), (true, false), (false, true)] {
        check_tls(&ca_pem, &cert_pem, &key_pem, zstd, zstd_stream).await;
    }
}

async fn check_tls(ca_pem: &str, cert_pem: &str, key_pem: &str, zstd: bool, zstd_stream: bool) {
    let server_tls = tls_server_config_tls13(cert_pem, key_pem).expect("server tls13");
    let client_tls = tls_client_config_tls13(&[ca_pem.as_bytes()]).expect("client tls13");

    let app = App::<()>::new()
        .title("Capnp TLS 1.3 Test")
        .target("api", ["capnp"])
        .capability(
            Capability::new("tls.ping", "Ping over TLS 1.3.")
                .audience(["api"])
                .output::<DoneOutput>()
                .run(|_input: (), _| async move {
                    Ok(DoneOutput {
                        done: "tls13-ok".to_string(),
                    })
                }),
        )
        .build()
        .expect("build app");

    let srv = Server::new(
        app,
        ServerOptions {
            target: "api".to_string(),
            mode: CapnpMode::Direct,
            context: Some(Arc::new(())),
            ..Default::default()
        },
    );
    let served = serve(
        srv,
        ServeOptions {
            tls: Some(server_tls),
            zstd,
            zstd_stream,
            ..Default::default()
        },
    )
    .await
    .expect("serve tls");

    let client = dial(DialOptions {
        address: Some(served.address.clone()),
        tls: Some(client_tls),
        tls_server_name: Some("localhost".to_string()),
        zstd,
        zstd_stream,
        mode: CapnpMode::Direct,
        ..Default::default()
    })
    .await
    .expect("dial tls13");

    let cancel = tokio_util::sync::CancellationToken::new();
    let outcome = client.invoke("tls.ping", json!({}), &cancel).await;
    assert_eq!(outcome, Outcome::Value(json!({"done": "tls13-ok"})));
    client.close().await;

    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut roots = rustls::RootCertStore::empty();
    for cert in rustls_pemfile::certs(&mut ca_pem.as_bytes()).flatten() {
        let _ = roots.add(cert);
    }
    let tls12_cfg = Arc::new(
        rustls::ClientConfig::builder_with_provider(provider)
            .with_protocol_versions(&[&rustls::version::TLS12])
            .expect("tls12")
            .with_root_certificates(roots)
            .with_no_client_auth(),
    );
    let tls12_err = dial(DialOptions {
        address: Some(served.address.clone()),
        tls: Some(tls12_cfg),
        tls_server_name: Some("localhost".to_string()),
        zstd,
        zstd_stream,
        mode: CapnpMode::Direct,
        ..Default::default()
    })
    .await;
    assert!(
        tls12_err.is_err(),
        "TLS 1.2 client must be rejected by TLS 1.3 server"
    );

    served.close().await;
}
