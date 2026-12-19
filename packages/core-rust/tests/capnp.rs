use std::sync::Arc;
use std::time::Duration;

use acid_cat_core::capnp::{
    AuthRefusal, CapnpMode, DialOptions, MuxOptions, ServeOptions, Server, ServerOptions,
    StreamOptions, TLS_ALPN, dial, serve, serve_tcp_listener, serve_tls_alpn,
    tls_client_config_tls13, tls_server_config_tls13,
};
use acid_cat_core::http as acidcat_http;
use acid_cat_core::{App, Capability, Emitted, Event, Outcome, SubscribeOptions};
use futures::StreamExt;
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::json;
use tokio::io::AsyncReadExt;
use tokio::sync::broadcast;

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

#[derive(Serialize, JsonSchema)]
struct TickPayload {
    message: String,
}

fn mux_test_app() -> (
    Arc<acid_cat_core::Application<broadcast::Sender<String>>>,
    broadcast::Sender<String>,
) {
    let (tx, _) = broadcast::channel::<String>(16);
    let app = App::<broadcast::Sender<String>>::new()
        .title("ALPN Mux Test")
        .target("api", ["http", "capnp"])
        .capability(
            Capability::new("tls.ping", "Ping over TLS 1.3.")
                .audience(["api"])
                .output::<DoneOutput>()
                .run(|_input: (), _| async move {
                    Ok(DoneOutput {
                        done: "mux-ok".to_string(),
                    })
                }),
        )
        .event(
            Event::new("ticks.emitted", "Emit tick messages.")
                .audience(["api"])
                .payload::<TickPayload>()
                .try_subscribe(
                    |_input: (), sub: acid_cat_core::Subscription<broadcast::Sender<String>>| {
                        let rx = sub.context().subscribe();
                        Ok(futures::stream::unfold(rx, |mut rx| async move {
                            let message = rx.recv().await.ok()?;
                            Some((Ok(Emitted::new(TickPayload { message })), rx))
                        }))
                    },
                ),
        )
        .build()
        .expect("build app");
    (app, tx)
}

#[tokio::test]
async fn serve_tls_alpn_multiplexes_capnp_and_http2_and_closes_cleanly() {
    let (ca_pem, cert_pem, key_pem) = test_tls_certs();
    let server_tls = tls_server_config_tls13(&cert_pem, &key_pem).expect("server tls");
    let client_tls = tls_client_config_tls13(&[ca_pem.as_bytes()]).expect("client tls");
    let (app, tx) = mux_test_app();

    let http_surface = Arc::new(acidcat_http::HttpSurface::new(
        app.clone(),
        Arc::new(tx.clone()),
        acidcat_http::HttpOptions {
            target: "api".to_string(),
            base: "/acidcat".to_string(),
            ..Default::default()
        },
    ));
    let tx_auth = tx.clone();
    let capnp_srv = Server::new(
        app.clone(),
        ServerOptions {
            target: "api".to_string(),
            mode: CapnpMode::Gate,
            authenticate: Some(Arc::new(move |req| {
                let tx_auth = tx_auth.clone();
                Box::pin(async move {
                    if req.bearer_token != "secret-token" {
                        return Err(AuthRefusal {
                            status: 401,
                            message: "Unauthorized.".to_string(),
                        });
                    }
                    Ok(Arc::new(tx_auth))
                })
            })),
            ..Default::default()
        },
    );

    let opts = MuxOptions::new("127.0.0.1:0", server_tls.clone());
    let served = serve_tls_alpn(
        capnp_srv,
        vec![("/acidcat".into(), http_surface.clone())],
        opts,
    )
    .await
    .expect("serve_tls_alpn");
    let url = served.url.clone().expect("https url");
    assert!(url.starts_with("https://"), "expected https url: {url}");

    let stalled = tokio::net::TcpStream::connect(&served.address)
        .await
        .expect("stalled tcp");

    let mut caller_h2_tls = (*client_tls).clone();
    caller_h2_tls.alpn_protocols = vec![b"h2".to_vec()];
    let caller_h2_tls = Arc::new(caller_h2_tls);

    let capnp_client = dial(DialOptions {
        address: Some(served.address.clone()),
        tls: Some(caller_h2_tls.clone()),
        tls_server_name: Some("localhost".to_string()),
        mode: CapnpMode::Gate,
        bearer_token: "secret-token".to_string(),
        ..Default::default()
    })
    .await
    .expect("dial capnp over ALPN mux");
    assert_eq!(caller_h2_tls.alpn_protocols, vec![b"h2".to_vec()]);

    let cancel = tokio_util::sync::CancellationToken::new();
    let capnp_outcome = capnp_client.invoke("tls.ping", json!({}), &cancel).await;
    assert_eq!(capnp_outcome, Outcome::Value(json!({"done": "mux-ok"})));

    let mut roots = rustls::RootCertStore::empty();
    for cert in rustls_pemfile::certs(&mut ca_pem.as_bytes()).flatten() {
        let _ = roots.add(cert);
    }
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut h2_cfg = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_protocol_versions(&[&rustls::version::TLS13])
        .expect("tls13")
        .with_root_certificates(roots.clone())
        .with_no_client_auth();
    h2_cfg.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    let h2_tcp = tokio::net::TcpStream::connect(&served.address)
        .await
        .expect("h2 tcp");
    let h2_tls = tokio_rustls::TlsConnector::from(Arc::new(h2_cfg))
        .connect(
            rustls::pki_types::ServerName::try_from("localhost".to_string()).unwrap(),
            h2_tcp,
        )
        .await
        .expect("h2 handshake");
    assert_eq!(h2_tls.get_ref().1.alpn_protocol(), Some(b"h2".as_slice()));
    let (mut h2_sender, h2_conn) = hyper::client::conn::http2::handshake(
        hyper_util::rt::TokioExecutor::new(),
        hyper_util::rt::TokioIo::new(h2_tls),
    )
    .await
    .expect("h2 client handshake");
    tokio::spawn(async move {
        let _ = h2_conn.await;
    });
    let h2_req = http::Request::builder()
        .method("POST")
        .uri("/acidcat/capabilities/tls.ping")
        .header("content-type", "application/json")
        .body(http_body_util::Full::new(bytes::Bytes::from_static(b"{}")))
        .expect("req");
    let h2_resp = h2_sender.send_request(h2_req).await.expect("h2 response");
    assert_eq!(h2_resp.status(), http::StatusCode::OK);
    assert_eq!(h2_resp.version(), http::Version::HTTP_2);

    let empty_cfg = rustls::ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])
        .expect("tls13")
        .with_root_certificates(roots)
        .with_no_client_auth();
    let h1_tcp = tokio::net::TcpStream::connect(&served.address)
        .await
        .expect("h1 tcp");
    let h1_tls = tokio_rustls::TlsConnector::from(Arc::new(empty_cfg))
        .connect(
            rustls::pki_types::ServerName::try_from("localhost".to_string()).unwrap(),
            h1_tcp,
        )
        .await
        .expect("empty alpn handshake");
    assert_eq!(h1_tls.get_ref().1.alpn_protocol(), None);
    let (mut h1_sender, h1_conn) =
        hyper::client::conn::http1::handshake(hyper_util::rt::TokioIo::new(h1_tls))
            .await
            .expect("h1 client handshake");
    tokio::spawn(async move {
        let _ = h1_conn.await;
    });
    let h1_req = http::Request::builder()
        .method("GET")
        .uri("/acidcat/capabilities")
        .header("host", "localhost")
        .body(http_body_util::Full::new(bytes::Bytes::new()))
        .expect("h1 req");
    let h1_resp = h1_sender.send_request(h1_req).await.expect("h1 response");
    assert_eq!(h1_resp.status(), http::StatusCode::OK);

    drop(stalled);

    let timeout_capnp_srv = Server::new(
        app.clone(),
        ServerOptions {
            target: "api".to_string(),
            mode: CapnpMode::Direct,
            context: Some(Arc::new(tx.clone())),
            ..Default::default()
        },
    );
    let mut timeout_opts = MuxOptions::new("127.0.0.1:0", server_tls);
    timeout_opts.handshake_timeout = Duration::from_millis(150);
    let timeout_served = serve_tls_alpn(
        timeout_capnp_srv,
        vec![("/acidcat".into(), http_surface)],
        timeout_opts,
    )
    .await
    .expect("serve_tls_alpn timeout");
    let mut stalled_timeout = tokio::net::TcpStream::connect(&timeout_served.address)
        .await
        .expect("stalled timeout tcp");
    let mut byte = [0u8; 1];
    let read_res = tokio::time::timeout(Duration::from_secs(2), stalled_timeout.read(&mut byte))
        .await
        .expect("stalled timeout");
    assert!(
        matches!(read_res, Ok(0) | Err(_)),
        "expected stalled peer closed, got {read_res:?}"
    );
    timeout_served.close().await;

    let http_client = acidcat_http::HttpClient::new(&format!("{url}/acidcat"))
        .expect("http client")
        .trust_certificate(&ca_pem);
    let mut sse_sub = http_client
        .subscribe("ticks.emitted", &json!({}), None, None)
        .await
        .expect("sse subscribe");
    let mut capnp_sub = capnp_client
        .subscribe("ticks.emitted", json!({}), SubscribeOptions::default())
        .await
        .expect("capnp subscribe");

    let _ = tx.send("before-close".to_string());
    let sse_first = sse_sub.next().await.expect("sse tick").expect("sse ok");
    assert_eq!(sse_first.data, json!({"message": "before-close"}));
    let capnp_first = capnp_sub
        .next()
        .await
        .expect("capnp tick")
        .expect("capnp ok");
    assert_eq!(capnp_first.data, json!({"message": "before-close"}));

    tokio::time::timeout(Duration::from_secs(3), served.close())
        .await
        .expect("mux close does not hang");
    assert!(
        tokio::time::timeout(Duration::from_secs(3), sse_sub.next())
            .await
            .expect("sse ends")
            .is_none()
    );
    assert!(
        tokio::time::timeout(Duration::from_secs(3), capnp_sub.next())
            .await
            .expect("capnp ends")
            .is_none()
    );
    capnp_client.close().await;
}

#[tokio::test]
async fn serve_tcp_listener_and_serve_stream() {
    let (ca_pem, cert_pem, key_pem) = test_tls_certs();
    let server_tls = tls_server_config_tls13(&cert_pem, &key_pem).expect("server tls");
    let client_tls = tls_client_config_tls13(&[ca_pem.as_bytes()]).expect("client tls");
    let (app, tx) = mux_test_app();
    let srv = Server::new(
        app.clone(),
        ServerOptions {
            target: "api".to_string(),
            mode: CapnpMode::Direct,
            context: Some(Arc::new(tx.clone())),
            ..Default::default()
        },
    );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let served = serve_tcp_listener(
        srv,
        listener,
        ServeOptions {
            tls: Some(server_tls),
            ..Default::default()
        },
    )
    .expect("serve_tcp_listener");

    let tcp = tokio::net::TcpStream::connect(&served.address)
        .await
        .expect("connect");
    let tls_stream = tokio_rustls::TlsConnector::from(client_tls)
        .connect(
            rustls::pki_types::ServerName::try_from("localhost".to_string()).unwrap(),
            tcp,
        )
        .await
        .expect("tls connect");
    assert_eq!(
        tls_stream.get_ref().1.alpn_protocol(),
        Some(TLS_ALPN.as_bytes())
    );
    drop(tls_stream);
    served.close().await;

    let stream_srv = Server::new(
        app,
        ServerOptions {
            target: "api".to_string(),
            mode: CapnpMode::Direct,
            context: Some(Arc::new(tx)),
            ..Default::default()
        },
    );
    let (server_io, client_io) = tokio::io::duplex(64 * 1024);
    stream_srv
        .serve_stream(server_io, StreamOptions::default())
        .expect("serve_stream");
    let client = acid_cat_core::capnp::Client::from_stream(
        client_io,
        DialOptions {
            mode: CapnpMode::Direct,
            ..Default::default()
        },
    )
    .expect("from_stream");
    let cancel = tokio_util::sync::CancellationToken::new();
    let out = client.invoke("tls.ping", json!({}), &cancel).await;
    assert_eq!(out, Outcome::Value(json!({"done": "mux-ok"})));
    client.close().await;
}
