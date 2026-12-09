use std::collections::{HashMap, HashSet};
use std::fmt;
use std::net::IpAddr;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use bytes::Bytes;
use ed25519_dalek::{Signer, SigningKey};
use hmac::{Hmac, Mac};
use http::Uri;
use http_body_util::{BodyExt, Full};
use rand::Rng;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use super::{
    KeyGate, KeyGates, OpenSession, RpcAnswer, RpcError, codes, subscribe_error,
    subscription_params,
};
use crate::session::SubscribeOptions;
use crate::subscription::Occurrences;
use acid_cat_catalog::canonical_json;

/// Tells if a URL is in the allowlist of the deployment.
pub type Allow = Arc<dyn Fn(&Uri) -> bool + Send + Sync>;

/// The settings of webhook delivery. Each limit has the default of spec/surfaces/mcp.md#webhook.
#[derive(Clone)]
pub struct WebhookOptions {
    /// The allowlist: a URL for which this function gives `true` gets deliveries with no verification.
    pub allow: Option<Allow>,
    /// Connect also to addresses that are not globally routable, for example `127.0.0.1`. Only for tests and private
    /// deployments. The default is `false`.
    pub allow_private_networks: bool,
    /// Certificates to trust beside the default authorities, in PEM form. A certificate of this list is trusted as
    /// the certificate of an endpoint, also when it is self-signed.
    pub trusted_certificates: Vec<String>,
    /// The maximum lifetime of a subscription. The default is 1 hour.
    pub max_ttl: Duration,
    /// The minimum lifetime of a subscription. The default is 1 minute.
    pub min_ttl: Duration,
    /// The maximum number of webhook subscriptions of one principal. The default is 100.
    pub max_subscriptions: usize,
    /// The maximum number of attempts to send one delivery. The default is 5.
    pub attempts: u32,
    /// The time in which the server makes the attempts of one delivery. The default is 15 minutes.
    pub retry_window: Duration,
    /// The time that the server waits for each answer. The default is 5 seconds.
    pub timeout: Duration,
    /// The time after a change of the secret in which the server signs with the old and the new secret. The default
    /// is 5 minutes.
    pub rotation_grace: Duration,
    /// The wait before the next attempt, after attempt number `attempt` (1 for the first) failed. The default is 10
    /// seconds, multiplied by 3 for each attempt.
    pub retry_delay: Arc<dyn Fn(u32) -> Duration + Send + Sync>,
    /// Private Ed25519 JSON Web Keys: `kty: "OKP"`, `crv: "Ed25519"`, a `kid` that is not empty, and `d`, the
    /// base64url of 32 bytes with no padding. Each request gets one `v1a,` signature for each key, in order, and the
    /// Server Card gives the public keys. The default is no key.
    pub signing_keys: Vec<Value>,
    /// The IP ranges from which the server sends its requests, as CIDR text, for the Server Card. The default is no
    /// range.
    pub egress_ip_ranges: Vec<String>,
}

impl Default for WebhookOptions {
    fn default() -> Self {
        WebhookOptions {
            allow: None,
            allow_private_networks: false,
            trusted_certificates: Vec::new(),
            max_ttl: Duration::from_secs(3600),
            min_ttl: Duration::from_secs(60),
            max_subscriptions: 100,
            attempts: 5,
            retry_window: Duration::from_secs(900),
            timeout: Duration::from_secs(5),
            rotation_grace: Duration::from_secs(300),
            retry_delay: Arc::new(|attempt| {
                Duration::from_secs(10 * 3u64.pow(attempt.saturating_sub(1)))
            }),
            signing_keys: Vec::new(),
            egress_ip_ranges: Vec::new(),
        }
    }
}

impl fmt::Debug for WebhookOptions {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("WebhookOptions")
            .field("allow_private_networks", &self.allow_private_networks)
            .field("max_ttl", &self.max_ttl)
            .field("min_ttl", &self.min_ttl)
            .field("max_subscriptions", &self.max_subscriptions)
            .field("egress_ip_ranges", &self.egress_ip_ranges)
            .finish_non_exhaustive()
    }
}

type WebhookError = &'static str;

struct SubscriptionState {
    secret: String,
    previous: Option<(String, Instant)>,
    expires_at: SystemTime,
    deadline: Instant,
    watermark: Option<String>,
    last_delivery_at: Option<String>,
    last_error: Option<WebhookError>,
}

struct Subscription {
    id: String,
    key: String,
    principal: String,
    url: Uri,
    ended: CancellationToken,
    state: Mutex<SubscriptionState>,
}

impl Subscription {
    fn lock(&self) -> MutexGuard<'_, SubscriptionState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn secrets(&self) -> Vec<String> {
        let state = self.lock();
        let mut secrets = vec![state.secret.clone()];
        if let Some((previous, until)) = &state.previous
            && Instant::now() < *until
        {
            secrets.push(previous.clone());
        }
        secrets
    }
}

struct WebhookSigner {
    kid: String,
    key: SigningKey,
}

impl WebhookSigner {
    fn read(jwk: &Value) -> Option<Self> {
        let member = |name: &str| jwk.get(name).and_then(Value::as_str);
        if member("kty") != Some("OKP") || member("crv") != Some("Ed25519") {
            return None;
        }
        let kid = member("kid").filter(|kid| !kid.is_empty())?;
        let seed: [u8; 32] = URL_SAFE_NO_PAD.decode(member("d")?).ok()?.try_into().ok()?;
        Some(WebhookSigner {
            kid: kid.to_owned(),
            key: SigningKey::from_bytes(&seed),
        })
    }

    fn public_jwk(&self) -> Value {
        json!({
            "kty": "OKP",
            "crv": "Ed25519",
            "kid": self.kid,
            "x": URL_SAFE_NO_PAD.encode(self.key.verifying_key().to_bytes()),
        })
    }
}

fn read_signing_keys(jwks: &[Value]) -> Vec<WebhookSigner> {
    let mut kids = HashSet::new();
    jwks.iter()
        .enumerate()
        .map(|(index, jwk)| {
            let signer = WebhookSigner::read(jwk).unwrap_or_else(|| {
                panic!(
                    "webhooks.signing_keys[{index}] must be a private Ed25519 JWK: kty \"OKP\", crv \"Ed25519\", a kid that is not empty, and d, the base64url of 32 bytes with no padding"
                )
            });
            assert!(
                kids.insert(signer.kid.clone()),
                "webhooks.signing_keys has the kid {} more than one time",
                signer.kid
            );
            signer
        })
        .collect()
}

fn is_cidr(text: &str) -> bool {
    let Some((address, prefix)) = text.split_once('/') else {
        return false;
    };
    let decimal = !prefix.is_empty()
        && prefix.bytes().all(|byte| byte.is_ascii_digit())
        && (prefix == "0" || !prefix.starts_with('0'));
    let Some(length) = prefix.parse::<u8>().ok().filter(|_| decimal) else {
        return false;
    };
    match address.parse::<IpAddr>() {
        Ok(IpAddr::V4(_)) => length <= 32,
        Ok(IpAddr::V6(_)) => length <= 128,
        Err(_) => false,
    }
}

pub(crate) struct Webhooks {
    options: WebhookOptions,
    signers: Vec<WebhookSigner>,
    tls: Arc<rustls::ClientConfig>,
    registry: Arc<Mutex<Registry>>,
    starting: KeyGates<tokio::sync::Mutex<()>>,
    verified: Mutex<HashSet<String>>,
    closed: CancellationToken,
    pumps: TaskTracker,
}

#[derive(Default)]
struct Registry {
    subscriptions: HashMap<String, Arc<Subscription>>,
    admitted: HashMap<String, usize>,
}

impl Registry {
    fn release(&mut self, principal: &str) {
        if let Some(count) = self.admitted.get_mut(principal) {
            *count -= 1;
            if *count == 0 {
                self.admitted.remove(principal);
            }
        }
    }
}

struct Admitted {
    registry: Arc<Mutex<Registry>>,
    principal: String,
    added: bool,
}

impl Admitted {
    fn add(mut self, key: String, subscription: Arc<Subscription>) {
        let mut registry = lock(&self.registry);
        registry.subscriptions.insert(key, subscription);
        registry.release(&self.principal);
        drop(registry);
        self.added = true;
    }
}

impl Drop for Admitted {
    fn drop(&mut self) {
        if !self.added {
            lock(&self.registry).release(&self.principal);
        }
    }
}

enum Sent {
    Delivered,
    Abandoned,
    Stopped,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The clamp is in milliseconds, before the conversion to a [`Duration`], so that a very large `ttlMs` such as
/// `1e22` cannot overflow.
fn granted_lifetime(ttl_ms: Option<f64>, min_ttl: Duration, max_ttl: Duration) -> Duration {
    let Some(ttl_ms) = ttl_ms else {
        return max_ttl;
    };
    let min_ms = min_ttl.as_secs_f64() * 1000.0;
    let max_ms = max_ttl.as_secs_f64() * 1000.0;
    Duration::from_secs_f64(ttl_ms.max(min_ms).min(max_ms) / 1000.0)
}

impl Webhooks {
    pub(crate) fn new(options: WebhookOptions) -> Arc<Self> {
        let signers = read_signing_keys(&options.signing_keys);
        if let Some(range) = options
            .egress_ip_ranges
            .iter()
            .find(|range| !is_cidr(range))
        {
            panic!("webhooks.egress_ip_ranges has {range:?}, which is not CIDR text");
        }
        let tls = Arc::new(crate::client::tls_config(&options.trusted_certificates));
        Arc::new(Webhooks {
            options,
            signers,
            tls,
            registry: Arc::default(),
            starting: Mutex::new(HashMap::new()),
            verified: Mutex::new(HashSet::new()),
            closed: CancellationToken::new(),
            pumps: TaskTracker::new(),
        })
    }

    pub(crate) fn card_info(&self) -> Option<Value> {
        let mut info = Map::new();
        if !self.signers.is_empty() {
            let keys: Vec<Value> = self.signers.iter().map(WebhookSigner::public_jwk).collect();
            info.insert("signingKeys".into(), json!({ "keys": keys }));
        }
        if !self.options.egress_ip_ranges.is_empty() {
            info.insert(
                "egressIpRanges".into(),
                json!(self.options.egress_ip_ranges),
            );
        }
        (!info.is_empty()).then_some(Value::Object(info))
    }

    pub(crate) async fn close(&self) {
        self.closed.cancel();
        let subscriptions: Vec<Arc<Subscription>> = lock(&self.registry)
            .subscriptions
            .drain()
            .map(|(_, subscription)| subscription)
            .collect();
        subscriptions
            .iter()
            .for_each(|subscription| subscription.ended.cancel());
        self.pumps.close();
        self.pumps.wait().await;
    }

    fn end(&self, subscription: &Arc<Subscription>) {
        subscription.ended.cancel();
        let mut registry = lock(&self.registry);
        if registry
            .subscriptions
            .get(&subscription.key)
            .is_some_and(|current| Arc::ptr_eq(current, subscription))
        {
            registry.subscriptions.remove(&subscription.key);
        }
    }

    pub(crate) async fn subscribe<C: Send + Sync + 'static>(
        self: &Arc<Self>,
        principal: &str,
        params: &Map<String, Value>,
        open: &OpenSession<C>,
    ) -> RpcAnswer {
        let read = subscription_params(params)?;
        let delivery = params
            .get("delivery")
            .and_then(Value::as_object)
            .filter(|delivery| delivery.get("mode") == Some(&json!("webhook")));
        let Some(delivery) = delivery else {
            return Err(RpcError::invalid_params(
                "delivery must be { mode: \"webhook\", url, secret }.",
            ));
        };
        let raw_url = delivery
            .get("url")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let url = raw_url.parse::<Uri>().ok().filter(|url| {
            url.scheme_str() == Some("https") && url.host().is_some_and(|host| !host.is_empty())
        });
        let Some(url) = url else {
            return Err(RpcError::invalid_params(
                "delivery.url must be an https URL.",
            ));
        };
        let secret = delivery
            .get("secret")
            .and_then(Value::as_str)
            .filter(|secret| secret_bytes(secret).is_some());
        let Some(secret) = secret.map(str::to_owned) else {
            return Err(RpcError::invalid_params(
                "delivery.secret must be whsec_ and the base64 of 24 to 64 bytes.",
            ));
        };
        let ttl_ms = match params.get("ttlMs") {
            None | Some(Value::Null) => None,
            Some(value) => match value.as_f64().filter(|ttl| ttl.is_finite() && *ttl >= 0.0) {
                Some(ttl) => Some(ttl),
                None => {
                    return Err(RpcError::invalid_params(
                        "ttlMs must be a number of milliseconds or null.",
                    ));
                }
            },
        };
        let key_value = json!([principal, raw_url, read.name, read.input]);
        let key = canonical_json(&key_value);
        let gate = KeyGate::enter(&self.starting, &key);
        let _held = gate.lock.lock().await;

        let existing = lock(&self.registry).subscriptions.get(&key).cloned();
        if let Some(subscription) = existing {
            if read.max_age_ms.is_invalid() {
                return Err(RpcError::invalid_params(
                    "maxAgeMs must be an integer that is 0 or more.",
                ));
            }
            {
                let mut state = subscription.lock();
                if state.secret != secret {
                    let old = std::mem::replace(&mut state.secret, secret);
                    state.previous = Some((old, Instant::now() + self.options.rotation_grace));
                }
            }
            self.grant(&subscription, ttl_ms);
            return Ok(result_of(&subscription));
        }

        let Some(admitted) = self.admit(principal) else {
            return Err(RpcError::new(
                codes::RESOURCE_EXHAUSTED,
                "Too many webhook subscriptions.",
            )
            .with_data(
                json!({ "limit": "subscriptions", "max": self.options.max_subscriptions }),
            ));
        };
        let digest = Sha256::digest(key.as_bytes());
        let id = format!(
            "sub_{}",
            digest[..8]
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>()
        );
        let session = open();
        let options = SubscribeOptions {
            cursor: read.cursor,
            max_age_ms: read.max_age_ms.subscribe_option(),
            cancel: CancellationToken::new(),
        };
        let occurrences = match session
            .open_subscription(&read.name, read.input, options)
            .await
        {
            Ok(occurrences) => occurrences,
            Err(failure) => {
                session.close();
                return Err(subscribe_error(&failure));
            }
        };
        let reason = if self.closed.is_cancelled() {
            Some("connection_refused")
        } else {
            self.verify(principal, &raw_url, &url, &id, &secret).await
        };
        if let Some(reason) = reason.or(self.closed.is_cancelled().then_some("connection_refused"))
        {
            drop(occurrences);
            session.close();
            return Err(RpcError::new(
                codes::CALLBACK_ENDPOINT,
                "The callback endpoint did not agree to get deliveries.",
            )
            .with_data(json!({ "reason": reason })));
        }
        let subscription = Arc::new(Subscription {
            id,
            key: key.clone(),
            principal: principal.to_owned(),
            url,
            ended: CancellationToken::new(),
            state: Mutex::new(SubscriptionState {
                secret,
                previous: None,
                expires_at: SystemTime::now(),
                deadline: Instant::now(),
                watermark: None,
                last_delivery_at: None,
                last_error: None,
            }),
        });
        admitted.add(key, subscription.clone());
        self.grant(&subscription, ttl_ms);

        let (webhooks, timed) = (self.clone(), subscription.clone());
        tokio::spawn(async move {
            loop {
                let deadline = timed.lock().deadline;
                tokio::select! {
                    () = timed.ended.cancelled() => return,
                    () = tokio::time::sleep_until(deadline) => {}
                }
                if timed.lock().deadline <= Instant::now() {
                    return webhooks.end(&timed);
                }
            }
        });
        let (webhooks, pumped) = (self.clone(), subscription.clone());
        self.pumps.spawn(async move {
            webhooks.pump(&pumped, occurrences).await;
            webhooks.end(&pumped);
            session.close();
        });
        Ok(result_of(&subscription))
    }

    fn admit(&self, principal: &str) -> Option<Admitted> {
        let mut registry = lock(&self.registry);
        let count = registry
            .subscriptions
            .values()
            .filter(|each| each.principal == principal)
            .count()
            + registry.admitted.get(principal).copied().unwrap_or(0);
        if count >= self.options.max_subscriptions {
            return None;
        }
        *registry.admitted.entry(principal.to_owned()).or_default() += 1;
        Some(Admitted {
            registry: self.registry.clone(),
            principal: principal.to_owned(),
            added: false,
        })
    }

    pub(crate) fn unsubscribe(&self, principal: &str, params: &Map<String, Value>) -> RpcAnswer {
        let name = params.get("name").and_then(Value::as_str);
        let url = params
            .get("delivery")
            .and_then(|delivery| delivery.get("url"))
            .and_then(Value::as_str);
        let (Some(name), Some(url)) = (name, url) else {
            return Err(RpcError::invalid_params(
                "events/unsubscribe needs name and delivery.url.",
            ));
        };
        let input = params
            .get("arguments")
            .cloned()
            .unwrap_or_else(|| json!({}));
        let key = canonical_json(&json!([principal, url, name, input]));
        let Some(subscription) = lock(&self.registry).subscriptions.get(&key).cloned() else {
            return Err(
                RpcError::new(codes::NOT_FOUND, "There is no such subscription.")
                    .with_data(json!({ "kind": "subscription" })),
            );
        };
        self.end(&subscription);
        Ok(Map::new())
    }

    fn grant(&self, subscription: &Subscription, ttl_ms: Option<f64>) {
        let lifetime = granted_lifetime(ttl_ms, self.options.min_ttl, self.options.max_ttl);
        let mut state = subscription.lock();
        state.expires_at = SystemTime::now() + lifetime;
        state.deadline = Instant::now() + lifetime;
    }

    async fn pump(&self, subscription: &Subscription, mut occurrences: Occurrences) {
        loop {
            let next = tokio::select! {
                () = subscription.ended.cancelled() => return,
                next = occurrences.next() => next,
            };
            match next {
                None => return,
                Some(Err(failure)) => {
                    let body = json!({ "type": "terminated", "error": { "code": codes::INTERNAL, "message": failure.message } });
                    self.deliver(
                        subscription,
                        &webhook_id(Some("terminated")),
                        &body.to_string(),
                    )
                    .await;
                    return;
                }
                Some(Ok(occurrence)) => {
                    let watermark = subscription.lock().watermark.clone();
                    if occurrence.truncated {
                        let gap = json!({ "type": "gap", "cursor": watermark });
                        if let Sent::Stopped = self
                            .deliver(subscription, &webhook_id(Some("gap")), &gap.to_string())
                            .await
                        {
                            return;
                        }
                    }
                    let cursor = occurrence.cursor.clone().or(watermark);
                    let mut body = occurrence.to_json_without_truncated();
                    if let Some(object) = body.as_object_mut() {
                        match &cursor {
                            Some(cursor) => object.insert("cursor".into(), json!(cursor)),
                            None => object.remove("cursor"),
                        };
                    }
                    if let Sent::Stopped = self
                        .deliver(subscription, &webhook_id(None), &body.to_string())
                        .await
                    {
                        return;
                    }
                    subscription.lock().watermark = cursor;
                }
            }
        }
    }

    async fn deliver(&self, subscription: &Subscription, webhook_id: &str, body: &str) -> Sent {
        let start = Instant::now();
        let mut attempt = 1;
        loop {
            if subscription.ended.is_cancelled() {
                return Sent::Stopped;
            }
            let headers = headers(
                &subscription.id,
                &subscription.secrets(),
                &self.signers,
                webhook_id,
                body,
            );
            let posted = self.post(&subscription.url, &headers, body).await;
            match posted {
                Ok((status, _)) if (200..300).contains(&status) => {
                    let mut state = subscription.lock();
                    state.last_delivery_at =
                        Some(humantime::format_rfc3339_millis(SystemTime::now()).to_string());
                    state.last_error = None;
                    return Sent::Delivered;
                }
                Ok((status, _)) => {
                    subscription.lock().last_error = Some(status_error(status));
                    if status == 410 || status == 413 {
                        return Sent::Abandoned;
                    }
                }
                Err(failure) => subscription.lock().last_error = Some(failure),
            }
            let delay = (self.options.retry_delay)(attempt);
            if attempt >= self.options.attempts
                || start.elapsed() + delay > self.options.retry_window
            {
                return Sent::Abandoned;
            }
            tokio::select! {
                () = subscription.ended.cancelled() => return Sent::Stopped,
                () = tokio::time::sleep(delay) => {}
            }
            attempt += 1;
        }
    }

    async fn verify(
        &self,
        principal: &str,
        raw_url: &str,
        url: &Uri,
        id: &str,
        secret: &str,
    ) -> Option<WebhookError> {
        let pair = canonical_json(&json!([principal, raw_url]));
        if lock(&self.verified).contains(&pair)
            || self.options.allow.as_ref().is_some_and(|allow| allow(url))
        {
            return None;
        }
        let challenge = URL_SAFE_NO_PAD.encode(rand::rng().random::<[u8; 24]>());
        let body = json!({ "type": "verification", "challenge": challenge }).to_string();
        let headers = headers(
            id,
            &[secret.to_owned()],
            &self.signers,
            &webhook_id(Some("verification")),
            &body,
        );
        let (status, text) = match self.post(url, &headers, &body).await {
            Ok(answer) => answer,
            Err(failure) => return Some(failure),
        };
        if (300..400).contains(&status) {
            return Some("challenge_failed");
        }
        if !(200..300).contains(&status) {
            return Some(status_error(status));
        }
        let answered = serde_json::from_str::<Value>(&text).ok().and_then(|value| {
            value
                .get("challenge")
                .and_then(Value::as_str)
                .map(str::to_owned)
        });
        if !answered
            .is_some_and(|answered| constant_time_eq(answered.as_bytes(), challenge.as_bytes()))
        {
            return Some("challenge_failed");
        }
        lock(&self.verified).insert(pair);
        None
    }

    async fn post(
        &self,
        url: &Uri,
        headers: &[(String, String)],
        body: &str,
    ) -> Result<(u16, String), WebhookError> {
        match tokio::time::timeout(self.options.timeout, self.send(url, headers, body)).await {
            Ok(result) => result,
            Err(_) => Err("timeout"),
        }
    }

    async fn send(
        &self,
        url: &Uri,
        headers: &[(String, String)],
        body: &str,
    ) -> Result<(u16, String), WebhookError> {
        let host = url
            .host()
            .unwrap_or_default()
            .trim_start_matches('[')
            .trim_end_matches(']')
            .to_owned();
        let accepts =
            |address: &IpAddr| self.options.allow_private_networks || is_globally_routable(address);
        let mut sender = crate::client::connect(url, &self.tls, &accepts).await?;
        let authority = url
            .authority()
            .map(|authority| authority.as_str().to_owned())
            .unwrap_or(host);
        let mut request = http::Request::builder()
            .method("POST")
            .uri(url.path_and_query().map_or("/", |path| path.as_str()))
            .header("Host", authority)
            .header("Content-Length", body.len().to_string());
        for (name, value) in headers {
            request = request.header(name.as_str(), value.as_str());
        }
        let request = request
            .body(Full::new(Bytes::from(body.to_owned())))
            .map_err(|_| "connection_refused")?;
        let answer = sender
            .send_request(request)
            .await
            .map_err(|_| "connection_refused")?;
        let status = answer.status().as_u16();
        let mut text = Vec::new();
        let mut answer_body = answer.into_body();
        while let Some(Ok(frame)) = answer_body.frame().await {
            if let Ok(data) = frame.into_data()
                && text.len() < 65_536
            {
                text.extend_from_slice(&data);
            }
        }
        Ok((status, String::from_utf8_lossy(&text).into_owned()))
    }
}

fn result_of(subscription: &Subscription) -> Map<String, Value> {
    let state = subscription.lock();
    let result = json!({
        "id": subscription.id,
        "refreshBefore": humantime::format_rfc3339_millis(state.expires_at).to_string(),
        "cursor": state.watermark,
        "truncated": false,
        "deliveryStatus": { "active": true, "lastDeliveryAt": state.last_delivery_at, "lastError": state.last_error },
    });
    result.as_object().cloned().unwrap_or_default()
}

fn headers(
    subscription_id: &str,
    secrets: &[String],
    signers: &[WebhookSigner],
    webhook_id: &str,
    body: &str,
) -> Vec<(String, String)> {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_secs());
    let signed = format!("{webhook_id}.{timestamp}.{body}");
    let hmacs = secrets.iter().filter_map(|secret| {
        let mut mac = Hmac::<Sha256>::new_from_slice(&secret_bytes(secret)?).ok()?;
        mac.update(signed.as_bytes());
        Some(format!(
            "v1,{}",
            STANDARD.encode(mac.finalize().into_bytes())
        ))
    });
    let ed25519 = signers.iter().map(|signer| {
        format!(
            "v1a,{}",
            STANDARD.encode(signer.key.sign(signed.as_bytes()).to_bytes())
        )
    });
    let signatures: Vec<String> = hmacs.chain(ed25519).collect();
    vec![
        ("Content-Type".into(), "application/json".into()),
        ("webhook-id".into(), webhook_id.into()),
        ("webhook-timestamp".into(), timestamp.to_string()),
        ("webhook-signature".into(), signatures.join(" ")),
        ("X-MCP-Subscription-Id".into(), subscription_id.into()),
    ]
}

/// The bytes of a Standard Webhooks secret: `whsec_` and the base64 of 24 to 64 bytes.
fn secret_bytes(secret: &str) -> Option<Vec<u8>> {
    let bytes = STANDARD.decode(secret.strip_prefix("whsec_")?).ok()?;
    (24..=64).contains(&bytes.len()).then_some(bytes)
}

fn webhook_id(control: Option<&str>) -> String {
    const ALPHANUMERIC: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let mut random = rand::rng();
    let characters: String = (0..24)
        .map(|_| ALPHANUMERIC[random.random_range(0..ALPHANUMERIC.len())] as char)
        .collect();
    match control {
        Some(control) => format!("msg_{control}_{characters}"),
        None => format!("msg_{characters}"),
    }
}

fn status_error(status: u16) -> WebhookError {
    if status >= 500 {
        "http_5xx"
    } else {
        "http_4xx"
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len()
        && a.iter()
            .zip(b)
            .fold(0u8, |difference, (x, y)| difference | (x ^ y))
            == 0
}

/// Tell if an IP address is globally routable: not in a special-purpose range of the IANA registries that is not
/// global, for example loopback, private, link-local, shared, documentation or multicast addresses.
fn is_globally_routable(address: &IpAddr) -> bool {
    let global_v4 = |[a, b, c, _]: [u8; 4]| {
        !(a == 0
            || a == 10
            || a == 127
            || (a == 100 && (64..=127).contains(&b))
            || (a == 169 && b == 254)
            || (a == 172 && (16..=31).contains(&b))
            || (a == 192 && b == 0 && (c == 0 || c == 2))
            || (a == 192 && b == 88 && c == 99)
            || (a == 192 && b == 168)
            || (a == 198 && (b == 18 || b == 19))
            || (a == 198 && b == 51 && c == 100)
            || (a == 203 && b == 0 && c == 113)
            || a >= 224)
    };
    match address {
        IpAddr::V4(v4) => global_v4(v4.octets()),
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return global_v4(mapped.octets());
            }
            let [a, b, c, d, ..] = v6.segments();
            !(v6.is_unspecified()
                || v6.is_loopback()
                || (a == 0x64 && b == 0xff9b)
                || (a == 0x100 && b == 0 && c == 0 && d == 0)
                || (a == 0x2001 && b < 0x200)
                || (a == 0x2001 && b == 0xdb8)
                || a == 0x2002
                || (a == 0x3fff && b < 0x1000)
                || a == 0x5f00)
                && (a & 0xe000) == 0x2000
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::{App, Application, Event};
    use crate::session::Session;

    struct Services;

    fn application() -> Arc<Application<Services>> {
        App::new()
            .title("Test")
            .target("mcp", ["mcp"])
            .event(
                Event::new("test.quiet", "Never give an occurrence.")
                    .audience(["mcp"])
                    .subscribe(|(), _| futures::stream::pending()),
            )
            .build()
            .unwrap_or_else(|problems| panic!("the application does not conform: {problems:?}"))
    }

    fn opener() -> OpenSession<Services> {
        let app = application();
        let context = Arc::new(Services);
        Arc::new(move || Session::open(&app, "mcp", context.clone()))
    }

    fn webhooks() -> Arc<Webhooks> {
        Webhooks::new(WebhookOptions {
            allow: Some(Arc::new(|_| true)),
            ..WebhookOptions::default()
        })
    }

    fn request(name: &str, ttl_ms: Value) -> Map<String, Value> {
        let secret = format!("whsec_{}", STANDARD.encode([7u8; 32]));
        let params = json!({
            "name": name,
            "delivery": { "mode": "webhook", "url": "https://example.com/hook", "secret": secret },
            "ttlMs": ttl_ms,
        });
        params.as_object().cloned().unwrap_or_default()
    }

    #[test]
    fn without_signing_keys_the_signature_header_has_only_the_hmac_signature() {
        let secret = format!("whsec_{}", STANDARD.encode([7u8; 32]));
        let unsigned = headers("sub", std::slice::from_ref(&secret), &[], "msg_1", "{}");
        let entries = unsigned
            .iter()
            .find(|(name, _)| name == "webhook-signature")
            .map(|(_, value)| value.as_str())
            .unwrap_or_default();
        assert!(
            entries.starts_with("v1,") && !entries.contains(' '),
            "{entries}"
        );
    }

    #[test]
    fn the_granted_lifetime_is_clamped_in_milliseconds() {
        let (min, max) = (Duration::from_secs(60), Duration::from_secs(3600));
        assert_eq!(granted_lifetime(Some(1e22), min, max), max);
        assert_eq!(granted_lifetime(Some(f64::MAX), min, max), max);
        assert_eq!(
            granted_lifetime(Some(120_000.0), min, max),
            Duration::from_secs(120)
        );
    }

    #[tokio::test]
    async fn the_lock_of_a_key_leaves_the_map_when_the_start_ends() {
        let webhooks = webhooks();
        let open = opener();
        let started = webhooks
            .subscribe("principal", &request("test.quiet", Value::Null), &open)
            .await;
        assert!(started.is_ok(), "the subscription starts: {started:?}");
        assert!(lock(&webhooks.starting).is_empty());

        let failed = webhooks
            .subscribe("principal", &request("test.unknown", Value::Null), &open)
            .await;
        assert!(failed.is_err(), "an unknown event fails");
        assert!(lock(&webhooks.starting).is_empty());
        webhooks.close().await;
    }

    #[tokio::test]
    async fn close_waits_until_the_deliveries_stop() {
        let webhooks = webhooks();
        let open = opener();
        for key in ["a", "b", "c"] {
            let mut params = request("test.quiet", Value::Null);
            if let Some(delivery) = params.get_mut("delivery") {
                delivery["url"] = json!(format!("https://example.com/{key}"));
            }
            let result = webhooks.subscribe("principal", &params, &open).await;
            assert!(result.is_ok(), "the subscription starts: {result:?}");
        }
        assert_eq!(webhooks.pumps.len(), 3);
        webhooks.close().await;
        assert!(
            webhooks.pumps.is_empty(),
            "close returns after each pump ends"
        );
        assert!(lock(&webhooks.registry).subscriptions.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn the_wait_for_an_answer_runs_on_the_clock_of_tokio_and_ends_with_timeout() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("the listener binds");
        let port = listener
            .local_addr()
            .expect("the listener has an address")
            .port();
        let silent = tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((stream, _)) = listener.accept().await {
                held.push(stream);
            }
        });
        let webhooks = Webhooks::new(WebhookOptions {
            allow_private_networks: true,
            ..WebhookOptions::default()
        });
        let url: Uri = format!("https://127.0.0.1:{port}/hook")
            .parse()
            .expect("the URL parses");
        let started = Instant::now();
        let answer = webhooks.post(&url, &[], "{}").await;
        assert_eq!(answer, Err("timeout"));
        assert_eq!(started.elapsed(), webhooks.options.timeout);
        silent.abort();
    }

    #[tokio::test]
    async fn a_defect_after_an_occurrence_sends_one_terminated_message_then_the_pump_ends() {
        use crate::app::{Emitted, NoPayload};
        use crate::outcome::Defect;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("the listener binds");
        let port = listener
            .local_addr()
            .expect("the listener has an address")
            .port();
        let received = Arc::new(Mutex::new(Vec::<Value>::new()));
        let recorded = received.clone();
        let receiver = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let recorded = recorded.clone();
                let answer = hyper::service::service_fn(
                    move |request: http::Request<hyper::body::Incoming>| {
                        let recorded = recorded.clone();
                        async move {
                            let body = request.into_body().collect().await?.to_bytes();
                            lock(&recorded)
                                .push(serde_json::from_slice(&body).unwrap_or(Value::Null));
                            Ok::<_, hyper::Error>(http::Response::new(Full::new(Bytes::new())))
                        }
                    },
                );
                tokio::spawn(
                    hyper::server::conn::http1::Builder::new()
                        .serve_connection(hyper_util::rt::TokioIo::new(stream), answer),
                );
            }
        });
        let app = App::new()
            .title("Test")
            .target("mcp", ["mcp"])
            .event(
                Event::new("test.failing", "Give one occurrence, then fail.")
                    .audience(["mcp"])
                    .subscribe(|(), _| {
                        futures::stream::iter([
                            Ok(Emitted::new(NoPayload {})),
                            Err(Defect::new("The sensor is down.")),
                        ])
                    }),
            )
            .build()
            .unwrap_or_else(|problems| panic!("the application does not conform: {problems:?}"));
        let session = Session::open(&app, "mcp", Arc::new(Services));
        let occurrences = session
            .subscribe("test.failing", json!({}), SubscribeOptions::default())
            .unwrap_or_else(|failure| panic!("the subscription starts: {}", failure.message));
        let webhooks = Webhooks::new(WebhookOptions {
            allow_private_networks: true,
            ..WebhookOptions::default()
        });
        let subscription = Subscription {
            id: "sub_test".to_owned(),
            key: "test".to_owned(),
            principal: "principal".to_owned(),
            url: format!("http://127.0.0.1:{port}/hook")
                .parse()
                .expect("the URL parses"),
            ended: CancellationToken::new(),
            state: Mutex::new(SubscriptionState {
                secret: format!("whsec_{}", STANDARD.encode([7u8; 32])),
                previous: None,
                expires_at: SystemTime::now(),
                deadline: Instant::now(),
                watermark: None,
                last_delivery_at: None,
                last_error: None,
            }),
        };

        webhooks.pump(&subscription, occurrences).await;
        let kinds: Vec<Value> = lock(&received)
            .iter()
            .map(|body| {
                body.get("type")
                    .or(body.get("name"))
                    .cloned()
                    .unwrap_or(Value::Null)
            })
            .collect();
        assert_eq!(kinds, [json!("test.failing"), json!("terminated")]);
        receiver.abort();
    }

    #[test]
    fn a_subscription_that_starts_counts_for_the_limit_until_it_ends() {
        let webhooks = Webhooks::new(WebhookOptions {
            max_subscriptions: 2,
            ..WebhookOptions::default()
        });
        let first = webhooks.admit("principal").expect("the first is admitted");
        let second = webhooks.admit("principal").expect("the second is admitted");
        assert!(
            webhooks.admit("principal").is_none(),
            "two subscriptions that start fill the limit"
        );
        assert!(
            webhooks.admit("other").is_some(),
            "another principal has its own limit"
        );
        drop(first);
        assert!(webhooks.admit("principal").is_some());
        drop(second);
        assert!(lock(&webhooks.registry).admitted.is_empty());
    }

    #[test]
    fn default_webhook_options_have_spec_defaults() {
        let defaults = WebhookOptions::default();
        assert!(!defaults.allow_private_networks);
        assert_eq!(defaults.attempts, 5);
        assert_eq!(defaults.retry_window, Duration::from_secs(900));
    }

    #[test]
    fn is_globally_routable_classifies_private_and_public_addresses() {
        let cases = [
            ("127.0.0.1", false),
            ("::1", false),
            ("10.0.0.1", false),
            ("172.16.0.1", false),
            ("192.168.1.1", false),
            ("169.254.169.254", false),
            ("fe80::1", false),
            ("100.64.0.1", false),
            ("fc00::1", false),
            ("::ffff:127.0.0.1", false),
            ("::ffff:10.0.0.1", false),
            ("93.184.216.34", true),
            ("2606:2800:220:1:248:1893:25c8:1946", true),
            ("::ffff:93.184.216.34", true),
        ];
        for (address, expected) in cases {
            let parsed: IpAddr = address.parse().expect("valid IP address");
            assert_eq!(is_globally_routable(&parsed), expected, "{address}");
        }
    }

    async fn spawn_tls_receiver<F>(
        server_config: Arc<rustls::ServerConfig>,
        handler: F,
    ) -> (u16, tokio::task::JoinHandle<()>)
    where
        F: Fn(Option<String>, Value) -> (u16, String) + Send + Sync + 'static,
    {
        let acceptor = tokio_rustls::TlsAcceptor::from(server_config);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("TLS receiver binds");
        let port = listener.local_addr().expect("receiver address").port();
        let handler = Arc::new(handler);
        let task = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let acceptor = acceptor.clone();
                let handler = handler.clone();
                tokio::spawn(async move {
                    let Ok(tls_stream) = acceptor.accept(stream).await else {
                        return;
                    };
                    let service = hyper::service::service_fn(
                        move |request: http::Request<hyper::body::Incoming>| {
                            let handler = handler.clone();
                            async move {
                                let webhook_id = request
                                    .headers()
                                    .get("webhook-id")
                                    .and_then(|value| value.to_str().ok())
                                    .map(str::to_owned);
                                let bytes = request.into_body().collect().await?.to_bytes();
                                let parsed = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
                                let (status, reply) = handler(webhook_id, parsed);
                                Ok::<_, hyper::Error>(
                                    http::Response::builder()
                                        .status(status)
                                        .header("Content-Type", "application/json")
                                        .body(Full::new(Bytes::from(reply)))
                                        .expect("valid HTTP response"),
                                )
                            }
                        },
                    );
                    let _ = hyper::server::conn::http1::Builder::new()
                        .serve_connection(hyper_util::rt::TokioIo::new(tls_stream), service)
                        .await;
                });
            }
        });
        (port, task)
    }

    fn request_for_url(name: &str, url: &str) -> Map<String, Value> {
        let secret = format!("whsec_{}", STANDARD.encode([7u8; 32]));
        let params = json!({
            "name": name,
            "delivery": { "mode": "webhook", "url": url, "secret": secret },
        });
        params.as_object().cloned().unwrap_or_default()
    }

    #[tokio::test]
    async fn default_private_network_policy_rejects_loopback_without_contacting_receiver() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let (_, server_config) = crate::client::test_tls_identity();
        let hits = Arc::new(AtomicUsize::new(0));
        let recorded = hits.clone();
        let (port, server) = spawn_tls_receiver(server_config, move |_, _| {
            recorded.fetch_add(1, Ordering::SeqCst);
            (200, "{}".to_owned())
        })
        .await;

        let webhooks = Webhooks::new(WebhookOptions::default());
        let open = opener();
        let url = format!("https://127.0.0.1:{port}/hook");
        let error = webhooks
            .subscribe("principal", &request_for_url("test.quiet", &url), &open)
            .await
            .expect_err("loopback is rejected by default");
        assert_eq!(error.code, codes::CALLBACK_ENDPOINT);
        assert_eq!(error.data, Some(json!({ "reason": "connection_refused" })));
        assert_eq!(hits.load(Ordering::SeqCst), 0);

        webhooks.close().await;
        server.abort();
    }

    #[tokio::test]
    async fn webhook_verification_rejects_untrusted_tls_and_accepts_trusted_certificate() {
        let (cert_pem, server_config) = crate::client::test_tls_identity();
        let (port, server) = spawn_tls_receiver(server_config, |_, body| {
            let challenge = body
                .get("challenge")
                .and_then(Value::as_str)
                .unwrap_or_default();
            (200, json!({ "challenge": challenge }).to_string())
        })
        .await;

        let open = opener();
        let url = format!("https://127.0.0.1:{port}/hook");

        let untrusted = Webhooks::new(WebhookOptions {
            allow_private_networks: true,
            ..WebhookOptions::default()
        });
        let error = untrusted
            .subscribe("principal", &request_for_url("test.quiet", &url), &open)
            .await
            .expect_err("self-signed cert without trust fails verification");
        assert_eq!(error.code, codes::CALLBACK_ENDPOINT);
        assert_eq!(error.data, Some(json!({ "reason": "tls_error" })));
        untrusted.close().await;

        let trusted = Webhooks::new(WebhookOptions {
            allow_private_networks: true,
            trusted_certificates: vec![cert_pem],
            ..WebhookOptions::default()
        });
        let ok = trusted
            .subscribe("principal", &request_for_url("test.quiet", &url), &open)
            .await;
        assert!(ok.is_ok(), "trusted self-signed cert verifies: {ok:?}");
        trusted.close().await;
        server.abort();
    }

    fn two_occurrence_opener() -> OpenSession<Services> {
        use crate::app::Emitted;

        #[derive(serde::Serialize, schemars::JsonSchema)]
        struct Seq {
            n: i64,
        }

        let app = App::new()
            .title("Test")
            .target("mcp", ["mcp"])
            .event(
                Event::new("test.seq", "Give two occurrences.")
                    .audience(["mcp"])
                    .payload::<Seq>()
                    .subscribe(|(), _| {
                        futures::stream::iter([
                            Ok(Emitted::new(Seq { n: 1 })),
                            Ok(Emitted::new(Seq { n: 2 })),
                        ])
                    }),
            )
            .build()
            .unwrap_or_else(|problems| panic!("the application does not conform: {problems:?}"));
        let context = Arc::new(Services);
        Arc::new(move || Session::open(&app, "mcp", context.clone()))
    }

    async fn run_retry_scenario(options: WebhookOptions, expected_first_attempts: usize) {
        let (cert_pem, server_config) = crate::client::test_tls_identity();
        let deliveries = Arc::new(Mutex::new(Vec::<(i64, String)>::new()));
        let done = Arc::new(tokio::sync::Notify::new());
        let recorded = deliveries.clone();
        let notify = done.clone();
        let (port, server) = spawn_tls_receiver(server_config, move |webhook_id, body| {
            if body.get("type").and_then(Value::as_str) == Some("verification") {
                let challenge = body
                    .get("challenge")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                return (200, json!({ "challenge": challenge }).to_string());
            }
            let n = body
                .get("data")
                .and_then(|data| data.get("n"))
                .and_then(Value::as_i64)
                .unwrap_or_default();
            lock(&recorded).push((n, webhook_id.unwrap_or_default()));
            if n == 1 {
                (500, String::new())
            } else {
                notify.notify_one();
                (200, String::new())
            }
        })
        .await;

        let webhooks = Webhooks::new(WebhookOptions {
            allow_private_networks: true,
            trusted_certificates: vec![cert_pem],
            ..options
        });
        let open = two_occurrence_opener();
        let url = format!("https://127.0.0.1:{port}/hook");
        let subscribed = webhooks
            .subscribe("principal", &request_for_url("test.seq", &url), &open)
            .await;
        assert!(subscribed.is_ok(), "subscribe succeeds: {subscribed:?}");

        tokio::time::timeout(Duration::from_secs(5), done.notified())
            .await
            .expect("second occurrence is delivered");
        webhooks.close().await;
        server.abort();

        let log = lock(&deliveries);
        let first: Vec<&str> = log
            .iter()
            .filter(|(n, _)| *n == 1)
            .map(|(_, id)| id.as_str())
            .collect();
        let second: Vec<&str> = log
            .iter()
            .filter(|(n, _)| *n == 2)
            .map(|(_, id)| id.as_str())
            .collect();
        assert_eq!(
            first.len(),
            expected_first_attempts,
            "first attempts: {log:?}"
        );
        assert!(first.iter().all(|id| !id.is_empty() && *id == first[0]));
        assert_eq!(second.len(), 1, "second occurrence delivered once: {log:?}");
        assert_ne!(second[0], first[0]);
    }

    #[tokio::test]
    async fn delivery_abandons_after_attempt_limit_and_delivers_next_occurrence() {
        run_retry_scenario(
            WebhookOptions {
                attempts: 3,
                retry_delay: Arc::new(|_| Duration::from_millis(5)),
                ..WebhookOptions::default()
            },
            3,
        )
        .await;
    }

    #[tokio::test]
    async fn delivery_abandons_when_next_retry_exceeds_retry_window_and_delivers_next_occurrence() {
        run_retry_scenario(
            WebhookOptions {
                attempts: 5,
                retry_window: Duration::from_millis(50),
                retry_delay: Arc::new(|_| Duration::from_millis(200)),
                ..WebhookOptions::default()
            },
            1,
        )
        .await;
    }
}
