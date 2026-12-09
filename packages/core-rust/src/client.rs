use std::net::{IpAddr, SocketAddr};
use std::pin::Pin;
use std::sync::Arc;

use bytes::Bytes;
use http::Uri;
use http_body_util::Full;
use hyper::client::conn::http1::SendRequest;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;

pub(crate) trait TransportStream: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> TransportStream for T {}

pub(crate) type BoxedStream = Pin<Box<dyn TransportStream>>;

pub(crate) async fn connect_stream(
    url: &Uri,
    tls: &Arc<rustls::ClientConfig>,
    accepts: &(dyn Fn(&IpAddr) -> bool + Sync),
) -> Result<BoxedStream, &'static str> {
    let secure = !matches!(url.scheme_str(), Some("http" | "ws"));
    let host = url
        .host()
        .unwrap_or_default()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_owned();
    let port = url.port_u16().unwrap_or(if secure { 443 } else { 80 });
    let addresses: Vec<SocketAddr> = match host.parse::<IpAddr>() {
        Ok(ip) => vec![SocketAddr::new(ip, port)],
        Err(_) => tokio::net::lookup_host((host.as_str(), port))
            .await
            .map_err(|_| "connection_refused")?
            .collect(),
    };
    let accepted = addresses
        .into_iter()
        .filter(|address| accepts(&address.ip()));
    let stream = connect_first(accepted).await.ok_or("connection_refused")?;
    let _ = stream.set_nodelay(true);
    if !secure {
        return Ok(Box::pin(stream));
    }
    let server_name = rustls::pki_types::ServerName::try_from(host).map_err(|_| "tls_error")?;
    let tls = tokio_rustls::TlsConnector::from(tls.clone())
        .connect(server_name, stream)
        .await
        .map_err(|_| "tls_error")?;
    Ok(Box::pin(tls))
}

#[cfg(unix)]
pub(crate) async fn connect_unix_stream(
    path: &std::path::Path,
) -> Result<BoxedStream, &'static str> {
    let stream = tokio::net::UnixStream::connect(path)
        .await
        .map_err(|_| "connection_refused")?;
    Ok(Box::pin(stream))
}

#[cfg(not(unix))]
pub(crate) async fn connect_unix_stream(
    _path: &std::path::Path,
) -> Result<BoxedStream, &'static str> {
    Err("connection_refused")
}

pub(crate) async fn connect_with_body<B>(
    url: &Uri,
    tls: &Arc<rustls::ClientConfig>,
    accepts: &(dyn Fn(&IpAddr) -> bool + Sync),
) -> Result<SendRequest<B>, &'static str>
where
    B: http_body::Body + Send + 'static,
    B::Data: Send,
    B::Error: Into<Box<dyn std::error::Error + Send + Sync>>,
{
    let stream = connect_stream(url, tls, accepts).await?;
    handshake_with_body(stream).await
}

pub(crate) async fn connect(
    url: &Uri,
    tls: &Arc<rustls::ClientConfig>,
    accepts: &(dyn Fn(&IpAddr) -> bool + Sync),
) -> Result<SendRequest<Full<Bytes>>, &'static str> {
    connect_with_body(url, tls, accepts).await
}

async fn connect_first(addresses: impl IntoIterator<Item = SocketAddr>) -> Option<TcpStream> {
    for address in addresses {
        if let Ok(stream) = TcpStream::connect(address).await {
            return Some(stream);
        }
    }
    None
}

#[cfg(unix)]
pub(crate) async fn connect_unix_with_body<B>(
    path: &std::path::Path,
) -> Result<SendRequest<B>, &'static str>
where
    B: http_body::Body + Send + 'static,
    B::Data: Send,
    B::Error: Into<Box<dyn std::error::Error + Send + Sync>>,
{
    let stream = tokio::net::UnixStream::connect(path)
        .await
        .map_err(|_| "connection_refused")?;
    handshake_with_body(stream).await
}

#[cfg(unix)]
pub(crate) async fn connect_unix(
    path: &std::path::Path,
) -> Result<SendRequest<Full<Bytes>>, &'static str> {
    connect_unix_with_body(path).await
}

#[cfg(not(unix))]
pub(crate) async fn connect_unix_with_body<B>(
    _path: &std::path::Path,
) -> Result<SendRequest<B>, &'static str>
where
    B: http_body::Body + Send + 'static,
    B::Data: Send,
    B::Error: Into<Box<dyn std::error::Error + Send + Sync>>,
{
    Err("connection_refused")
}

#[cfg(not(unix))]
pub(crate) async fn connect_unix(
    _path: &std::path::Path,
) -> Result<SendRequest<Full<Bytes>>, &'static str> {
    Err("connection_refused")
}

async fn handshake_with_body<S, B>(stream: S) -> Result<SendRequest<B>, &'static str>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + Unpin + 'static,
    B: http_body::Body + Send + 'static,
    B::Data: Send,
    B::Error: Into<Box<dyn std::error::Error + Send + Sync>>,
{
    let (sender, connection) =
        hyper::client::conn::http1::handshake(hyper_util::rt::TokioIo::new(stream))
            .await
            .map_err(|_| "connection_refused")?;
    tokio::spawn(connection);
    Ok(sender)
}

pub(crate) fn tls_config(trusted: &[String]) -> rustls::ClientConfig {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut roots = rustls::RootCertStore {
        roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
    };
    let mut pinned = Vec::new();
    for pem in trusted {
        for certificate in rustls_pemfile::certs(&mut pem.as_bytes()).flatten() {
            let _ = roots.add(certificate.clone());
            pinned.push(certificate);
        }
    }
    let webpki = rustls::client::WebPkiServerVerifier::builder_with_provider(
        Arc::new(roots),
        provider.clone(),
    )
    .build();
    let builder = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions();
    match (webpki, builder) {
        (Ok(webpki), Ok(builder)) => builder
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(Verifier {
                webpki,
                pinned,
                provider,
            }))
            .with_no_client_auth(),
        // The ring provider always has default protocol versions, and the default roots are never empty.
        _ => rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map(|builder| {
                builder
                    .with_root_certificates(rustls::RootCertStore::empty())
                    .with_no_client_auth()
            })
            .unwrap_or_else(|_| {
                unreachable!("the ring provider supports the default protocol versions")
            }),
    }
}

#[derive(Debug)]
struct Verifier {
    webpki: Arc<rustls::client::WebPkiServerVerifier>,
    pinned: Vec<rustls::pki_types::CertificateDer<'static>>,
    provider: Arc<rustls::crypto::CryptoProvider>,
}

impl rustls::client::danger::ServerCertVerifier for Verifier {
    fn verify_server_cert(
        &self,
        end_entity: &rustls::pki_types::CertificateDer<'_>,
        intermediates: &[rustls::pki_types::CertificateDer<'_>],
        server_name: &rustls::pki_types::ServerName<'_>,
        ocsp_response: &[u8],
        now: rustls::pki_types::UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        if self
            .pinned
            .iter()
            .any(|pinned| pinned.as_ref() == end_entity.as_ref())
        {
            return Ok(rustls::client::danger::ServerCertVerified::assertion());
        }
        self.webpki
            .verify_server_cert(end_entity, intermediates, server_name, ocsp_response, now)
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        certificate: &rustls::pki_types::CertificateDer<'_>,
        signature: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(
            message,
            certificate,
            signature,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        certificate: &rustls::pki_types::CertificateDer<'_>,
        signature: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(
            message,
            certificate,
            signature,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

#[cfg(test)]
pub(crate) fn test_tls_identity() -> (String, Arc<rustls::ServerConfig>) {
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(1);
    let unique = COUNTER.fetch_add(1, Ordering::Relaxed);
    let directory = std::env::temp_dir().join(format!(
        "acid-cat-core-rust-tls-{}-{unique}",
        std::process::id()
    ));
    std::fs::create_dir_all(&directory).expect("the TLS directory is created");
    let cert_path = directory.join("cert.pem");
    let key_path = directory.join("key.pem");
    let status = Command::new("openssl")
        .args([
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
            "/CN=localhost",
            "-addext",
            "subjectAltName=DNS:localhost,IP:127.0.0.1",
            "-keyout",
        ])
        .arg(&key_path)
        .arg("-out")
        .arg(&cert_path)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .expect("openssl runs");
    assert!(status.success(), "openssl generates a test certificate");
    let cert_pem = std::fs::read_to_string(&cert_path).expect("cert PEM reads");
    let key_pem = std::fs::read_to_string(&key_path).expect("key PEM reads");
    let _ = std::fs::remove_dir_all(&directory);

    let certs: Vec<_> = rustls_pemfile::certs(&mut cert_pem.as_bytes())
        .map(|entry| entry.expect("valid cert DER"))
        .collect();
    let key = rustls_pemfile::private_key(&mut key_pem.as_bytes())
        .expect("valid key PEM")
        .expect("private key present");
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let server_config = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .expect("ring supports default TLS versions")
        .with_no_client_auth()
        .with_single_cert(certs, key)
        .expect("TLS server config builds");
    (cert_pem, Arc::new(server_config))
}

#[cfg(test)]
mod tests {
    use std::net::{IpAddr, Ipv6Addr, SocketAddr};

    use tokio::net::TcpListener;

    use super::connect_first;

    #[tokio::test]
    async fn connect_first_reaches_a_later_address_when_an_earlier_one_has_no_listener() {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("the listener binds");
        let listening = listener.local_addr().expect("the listener has an address");
        let silent = SocketAddr::new(IpAddr::V6(Ipv6Addr::LOCALHOST), listening.port());

        let stream = connect_first([silent, listening])
            .await
            .expect("the client connects");

        assert_eq!(
            stream.peer_addr().expect("the stream has a peer"),
            listening
        );
        listener.accept().await.expect("the listener accepts");
    }
}
