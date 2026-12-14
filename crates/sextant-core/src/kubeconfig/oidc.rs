//! The kubeconfig's `oidc` auth provider, refreshed as kubectl refreshes it (#429, ADR-0175).
//!
//! kube-client without its `oidc` feature sends the provider's `id-token` as a fixed bearer token, so a connection
//! fails as soon as the token expires (Keycloak's default: five minutes). Its `oidc` feature refreshes, but only for a
//! client with a secret, only against the system's root certificates and never through a proxy, while client-go
//! (`plugin/pkg/client/auth/oidc/oidc.go`) needs no `client-secret` (public clients), trusts
//! `idp-certificate-authority`/`-data` instead of the system's roots when given, and goes through the environment's
//! proxy. So Sextant's connections take the provider out of the kubeconfig before kube reads it ([`take_provider`])
//! and put the token on each request themselves ([`OidcLayer`]), refreshing it the way client-go does:
//!
//! - the stored `id-token` is used while its `exp` is more than [`SKEW`] away;
//! - otherwise the `refresh-token` is sent to the token endpoint named by `<idp-issuer-url>/.well-known/openid-configuration`
//!   (`grant_type=refresh_token`), the client's credentials in a Basic header first and as form fields when that is
//!   refused (golang.org/x/oauth2's auto-detection), `client_secret` only when there is one;
//! - the answer's `id_token` is used from then on, and its `refresh_token`, when it brings one, replaces the old one.
//!
//! Unlike kubectl, Sextant keeps the new tokens in memory and never writes them back into the kubeconfig
//! (ADR-0084): a new connection starts again from the file's tokens. The issuer and the token endpoint must be
//! HTTPS (plain HTTP only to a loopback address); no token, secret or answer body ever goes into an error or a log.

use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use base64::Engine;
use futures::future::BoxFuture;
use http::{HeaderValue, Request, Uri, header};
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Bytes;
use hyper_util::client::legacy::Client as HyperClient;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::client::legacy::connect::proxy::Tunnel;
use hyper_util::rt::TokioExecutor;
use k8s_openapi::jiff::Timestamp;
use kube::config::Kubeconfig;
use secrecy::{ExposeSecret, SecretString};

use crate::error::{CoreError, CoreResult, ErrorCode};

/// The auth provider's name in a kubeconfig.
pub const PROVIDER: &str = "oidc";

/// An `id-token` this close to its `exp` is refreshed before it is sent.
pub const SKEW: Duration = Duration::from_secs(10);

/// One request to the identity provider (discovery or token).
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

/// The largest answer read from the identity provider.
const MAX_BODY: usize = 1024 * 1024;

/// The largest certificate file `idp-certificate-authority` may name.
const MAX_CA_FILE: u64 = 1024 * 1024;

/// The longest text of the provider's own error kept in a message.
const MAX_REASON: usize = 200;

/// Why a token could not be had. Its text is meant for the user and never holds a token, a secret or an answer body.
#[derive(Debug, Clone)]
pub struct OidcError(String);

impl std::fmt::Display for OidcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for OidcError {}

impl OidcError {
    fn new(text: impl Into<String>) -> Self {
        Self(text.into())
    }
}

/// The provider of the context in use, taken out of `kubeconfig` so kube does not send its `id-token` as a fixed
/// token; `None` when that context's user has no `oidc` provider. A certificate authority that cannot be read is a
/// kubeconfig error.
pub fn take_provider(kubeconfig: &mut Kubeconfig) -> CoreResult<Option<Arc<OidcAuth>>> {
    let Some(user) = kubeconfig.current_context.as_ref().and_then(|current| {
        kubeconfig
            .contexts
            .iter()
            .find(|c| &c.name == current)?
            .context
            .as_ref()
            .map(|c| c.user.clone())
    }) else {
        return Ok(None);
    };
    let Some(auth) = kubeconfig
        .auth_infos
        .iter_mut()
        .find(|a| user.as_deref() == Some(a.name.as_str()))
        .and_then(|a| a.auth_info.as_mut())
    else {
        return Ok(None);
    };
    if auth
        .auth_provider
        .as_ref()
        .is_none_or(|p| p.name != PROVIDER)
    {
        return Ok(None);
    }
    let provider = auth.auth_provider.take().expect("checked above");
    OidcAuth::from_config(&provider.config).map(|auth| Some(Arc::new(auth)))
}

/// The tokens of one connection and how to refresh them.
pub struct OidcAuth {
    state: tokio::sync::Mutex<State>,
    issuer: Option<String>,
    client_id: Option<String>,
    client_secret: Option<SecretString>,
    http: Http,
}

struct State {
    id_token: Option<SecretString>,
    refresh_token: Option<SecretString>,
    token_endpoint: Option<String>,
    /// The way the identity provider took the client's credentials the last time.
    style: Option<AuthStyle>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum AuthStyle {
    Header,
    Params,
}

impl OidcAuth {
    fn from_config(config: &std::collections::HashMap<String, String>) -> CoreResult<Self> {
        let value = |key: &str| config.get(key).map(|v| v.trim()).filter(|v| !v.is_empty());
        let ca = match (
            value("idp-certificate-authority-data"),
            value("idp-certificate-authority"),
        ) {
            (Some(data), _) => Some(
                base64::engine::general_purpose::STANDARD
                    .decode(data)
                    .map_err(|_| {
                        kubeconfig_error("its idp-certificate-authority-data is not base64")
                    })?,
            ),
            (None, Some(path)) => Some(
                super::expiry::read_capped(std::path::Path::new(path), MAX_CA_FILE).ok_or_else(
                    || {
                        kubeconfig_error(&format!(
                            "its idp-certificate-authority file {path} cannot be read"
                        ))
                    },
                )?,
            ),
            (None, None) => None,
        };
        let issuer = value("idp-issuer-url").map(|u| u.trim_end_matches('/').to_owned());
        let http = Http::new(ca.as_deref(), issuer.as_deref())?;
        Ok(Self {
            state: tokio::sync::Mutex::new(State {
                id_token: value("id-token").map(|t| SecretString::from(t.to_owned())),
                refresh_token: value("refresh-token").map(|t| SecretString::from(t.to_owned())),
                token_endpoint: None,
                style: None,
            }),
            issuer,
            client_id: value("client-id").map(str::to_owned),
            client_secret: value("client-secret").map(|s| SecretString::from(s.to_owned())),
            http,
        })
    }

    /// The `id-token` to send: the stored one while it is valid, else a refreshed one.
    pub async fn id_token(&self) -> Result<SecretString, OidcError> {
        let mut state = self.state.lock().await;
        if let Some(token) = &state.id_token
            && valid(token.expose_secret(), Timestamp::now())
        {
            return Ok(token.clone());
        }
        let Some(refresh_token) = state.refresh_token.clone() else {
            return Err(OidcError::new(
                "the OIDC id-token of the kubeconfig has expired and it has no refresh-token to get a new one: sign \
                 in again",
            ));
        };
        let (Some(issuer), Some(client_id)) = (&self.issuer, &self.client_id) else {
            return Err(OidcError::new(
                "the OIDC id-token of the kubeconfig has expired, and without idp-issuer-url and client-id it cannot \
                 be refreshed: sign in again",
            ));
        };
        let endpoint = match &state.token_endpoint {
            Some(endpoint) => endpoint.clone(),
            None => {
                let endpoint = self.token_endpoint(issuer).await?;
                state.token_endpoint = Some(endpoint.clone());
                endpoint
            }
        };
        let styles = match state.style {
            Some(style) => vec![style],
            None => vec![AuthStyle::Header, AuthStyle::Params],
        };
        let mut last = None;
        for style in styles {
            let answer = self
                .refresh(&endpoint, client_id, &refresh_token, style)
                .await?;
            if answer.status.is_success() {
                state.style = Some(style);
                let tokens = read_tokens(&answer.body)?;
                if let Some(rotated) = tokens.refresh_token {
                    state.refresh_token = Some(SecretString::from(rotated));
                }
                let id_token = SecretString::from(tokens.id_token);
                state.id_token = Some(id_token.clone());
                return Ok(id_token);
            }
            last = Some(answer);
        }
        let answer = last.expect("at least one style was tried");
        Err(OidcError::new(format!(
            "the identity provider did not give a new OIDC id-token ({}{}): sign in again",
            answer.status,
            provider_reason(&answer.body)
                .map(|r| format!(", {r}"))
                .unwrap_or_default()
        )))
    }

    /// The token endpoint from the issuer's discovery document.
    async fn token_endpoint(&self, issuer: &str) -> Result<String, OidcError> {
        let uri = allowed_uri(
            &format!("{issuer}/.well-known/openid-configuration"),
            "idp-issuer-url",
        )?;
        let request = Request::get(uri)
            .body(Full::new(Bytes::new()))
            .map_err(|_| {
                OidcError::new("the idp-issuer-url of the kubeconfig is not a valid URL")
            })?;
        let answer = self.http.send(request).await?;
        if !answer.status.is_success() {
            return Err(OidcError::new(format!(
                "the identity provider at {} did not give its OpenID configuration ({})",
                host_of(issuer),
                answer.status
            )));
        }
        #[derive(serde::Deserialize)]
        struct Discovery {
            token_endpoint: String,
        }
        let discovery: Discovery = serde_json::from_slice(&answer.body).map_err(|_| {
            OidcError::new(format!(
                "the OpenID configuration of {} names no token endpoint",
                host_of(issuer)
            ))
        })?;
        allowed_uri(&discovery.token_endpoint, "token endpoint")?;
        Ok(discovery.token_endpoint)
    }

    async fn refresh(
        &self,
        endpoint: &str,
        client_id: &str,
        refresh_token: &SecretString,
        style: AuthStyle,
    ) -> Result<Answer, OidcError> {
        let request = self.refresh_request(endpoint, client_id, refresh_token, style)?;
        self.http.send(request).await
    }

    /// The token request of `style`: the client's credentials in a Basic header or as form fields.
    fn refresh_request(
        &self,
        endpoint: &str,
        client_id: &str,
        refresh_token: &SecretString,
        style: AuthStyle,
    ) -> Result<Request<Full<Bytes>>, OidcError> {
        let secret = self.client_secret.as_ref().map(|s| s.expose_secret());
        let mut form = form_urlencoded::Serializer::new(String::new());
        form.append_pair("grant_type", "refresh_token");
        form.append_pair("refresh_token", refresh_token.expose_secret());
        let mut request = Request::post(allowed_uri(endpoint, "token endpoint")?)
            .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
            .header(header::ACCEPT, "application/json");
        match style {
            AuthStyle::Header => {
                // As golang.org/x/oauth2: both parts URL-encoded, an empty secret kept as empty.
                let pair = format!(
                    "{}:{}",
                    form_urlencoded::byte_serialize(client_id.as_bytes()).collect::<String>(),
                    form_urlencoded::byte_serialize(secret.unwrap_or_default().as_bytes())
                        .collect::<String>()
                );
                let mut value = HeaderValue::from_str(&format!(
                    "Basic {}",
                    base64::engine::general_purpose::STANDARD.encode(pair)
                ))
                .map_err(|_| OidcError::new("the client-id of the kubeconfig cannot be sent"))?;
                value.set_sensitive(true);
                request = request.header(header::AUTHORIZATION, value);
            }
            AuthStyle::Params => {
                form.append_pair("client_id", client_id);
                if let Some(secret) = secret {
                    form.append_pair("client_secret", secret);
                }
            }
        }
        request
            .body(Full::new(Bytes::from(form.finish())))
            .map_err(|_| OidcError::new("the token endpoint is not a valid URL"))
    }
}

/// Whether a JWT's `exp` is more than [`SKEW`] after `now`. A token that is not a JWT with `exp` counts as expired,
/// as client-go treats it.
fn valid(token: &str, now: Timestamp) -> bool {
    super::expiry::jwt_expiry(token)
        .and_then(|exp| exp.parse::<Timestamp>().ok())
        .is_some_and(|exp| now + SKEW < exp)
}

struct Tokens {
    id_token: String,
    refresh_token: Option<String>,
}

fn read_tokens(body: &[u8]) -> Result<Tokens, OidcError> {
    #[derive(serde::Deserialize)]
    struct Answer {
        id_token: Option<String>,
        refresh_token: Option<String>,
    }
    let answer: Answer = serde_json::from_slice(body)
        .map_err(|_| OidcError::new("the identity provider's token answer is not JSON"))?;
    let id_token = answer
        .id_token
        .filter(|t| !t.is_empty())
        .ok_or_else(|| OidcError::new("the identity provider's token answer has no id_token"))?;
    Ok(Tokens {
        id_token,
        refresh_token: answer.refresh_token.filter(|t| !t.is_empty()),
    })
}

/// The provider's own `error` and `error_description` (RFC 6749 §5.2), clipped, for the message; never the rest of
/// the body.
fn provider_reason(body: &[u8]) -> Option<String> {
    #[derive(serde::Deserialize)]
    struct Failure {
        error: Option<String>,
        error_description: Option<String>,
    }
    let failure: Failure = serde_json::from_slice(body).ok()?;
    let text = match (failure.error, failure.error_description) {
        (Some(error), Some(description)) => format!("{error}: {description}"),
        (Some(error), None) => error,
        (None, Some(description)) => description,
        (None, None) => return None,
    };
    let clean: String = text
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_REASON)
        .collect();
    (!clean.is_empty()).then_some(clean)
}

/// `text` as a URI when it is HTTPS, or HTTP to a loopback address.
fn allowed_uri(text: &str, what: &str) -> Result<Uri, OidcError> {
    let uri: Uri = text
        .parse()
        .map_err(|_| OidcError::new(format!("the OIDC {what} is not a valid URL")))?;
    let loopback = uri.host().is_some_and(|host| {
        host == "localhost"
            || host
                .trim_start_matches('[')
                .trim_end_matches(']')
                .parse::<std::net::IpAddr>()
                .is_ok_and(|ip| ip.is_loopback())
    });
    match uri.scheme_str() {
        Some("https") => Ok(uri),
        Some("http") if loopback => Ok(uri),
        _ => Err(OidcError::new(format!(
            "the OIDC {what} must be an https:// URL"
        ))),
    }
}

/// The host of a URL for a message, never its path or query.
fn host_of(url: &str) -> String {
    url.parse::<Uri>()
        .ok()
        .and_then(|u| u.host().map(str::to_owned))
        .unwrap_or_else(|| "the idp-issuer-url".to_owned())
}

fn kubeconfig_error(why: &str) -> CoreError {
    CoreError::new(
        ErrorCode::Kubeconfig,
        format!("the kubeconfig's OIDC sign-in cannot be used: {why}"),
    )
}

struct Answer {
    status: http::StatusCode,
    body: Bytes,
}

/// The HTTPS client to the identity provider: the kubeconfig's certificate authority when it names one, else the
/// system's; through the environment's HTTP proxy when it names one for the issuer (`HTTPS_PROXY`, `NO_PROXY`), as
/// client-go's `http.ProxyFromEnvironment`.
enum Http {
    Direct(HyperClient<hyper_rustls::HttpsConnector<HttpConnector>, Full<Bytes>>),
    Proxied(HyperClient<hyper_rustls::HttpsConnector<Tunnel<HttpConnector>>, Full<Bytes>>),
}

impl Http {
    fn new(ca: Option<&[u8]>, issuer: Option<&str>) -> CoreResult<Self> {
        let tls = tls_config(ca)?;
        let mut tcp = HttpConnector::new();
        tcp.enforce_http(false);
        tcp.set_connect_timeout(Some(REQUEST_TIMEOUT));
        let builder = || HyperClient::builder(TokioExecutor::new());
        let https = |tls| {
            hyper_rustls::HttpsConnectorBuilder::new()
                .with_tls_config(tls)
                .https_or_http()
                .enable_http1()
        };
        let proxy = issuer
            .and_then(|issuer| issuer.parse::<Uri>().ok())
            .and_then(|uri| proxy_for(&uri));
        Ok(match proxy {
            Some((proxy, auth)) => {
                let mut tunnel = Tunnel::new(proxy, tcp);
                if let Some(auth) = auth {
                    tunnel = tunnel.with_auth(auth);
                }
                Self::Proxied(builder().build(https(tls).wrap_connector(tunnel)))
            }
            None => Self::Direct(builder().build(https(tls).wrap_connector(tcp))),
        })
    }

    async fn send(&self, request: Request<Full<Bytes>>) -> Result<Answer, OidcError> {
        let host = request.uri().host().unwrap_or_default().to_owned();
        let unreachable =
            || OidcError::new(format!("the identity provider at {host} cannot be reached"));
        let response = tokio::time::timeout(REQUEST_TIMEOUT, async {
            match self {
                Self::Direct(client) => client.request(request).await,
                Self::Proxied(client) => client.request(request).await,
            }
        })
        .await
        .map_err(|_| {
            OidcError::new(format!(
                "the identity provider at {host} did not answer in time"
            ))
        })?
        .map_err(|_| unreachable())?;
        let status = response.status();
        let body = tokio::time::timeout(
            REQUEST_TIMEOUT,
            Limited::new(response.into_body(), MAX_BODY).collect(),
        )
        .await
        .map_err(|_| unreachable())?
        .map_err(|_| unreachable())?
        .to_bytes();
        Ok(Answer { status, body })
    }
}

fn tls_config(ca: Option<&[u8]>) -> CoreResult<rustls::ClientConfig> {
    use rustls::pki_types::CertificateDer;
    use rustls::pki_types::pem::PemObject;
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let builder = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|_| kubeconfig_error("no TLS version is available"))?;
    let config = match ca {
        Some(pem) => {
            let mut roots = rustls::RootCertStore::empty();
            for certificate in CertificateDer::pem_slice_iter(pem) {
                let certificate = certificate
                    .map_err(|_| kubeconfig_error("its idp-certificate-authority is not PEM"))?;
                roots.add(certificate).map_err(|_| {
                    kubeconfig_error("its idp-certificate-authority holds a bad certificate")
                })?;
            }
            if roots.is_empty() {
                return Err(kubeconfig_error(
                    "its idp-certificate-authority holds no certificate",
                ));
            }
            builder.with_root_certificates(roots).with_no_client_auth()
        }
        None => {
            use rustls_platform_verifier::BuilderVerifierExt;
            builder
                .with_platform_verifier()
                .map_err(|_| kubeconfig_error("the system's certificates cannot be read"))?
                .with_no_client_auth()
        }
    };
    Ok(config)
}

/// The proxy the environment names for `uri` (`HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY`, minus `NO_PROXY`) when it is an
/// `http://` proxy, with its Basic credentials; the issuer is reached directly otherwise.
fn proxy_for(uri: &Uri) -> Option<(Uri, Option<HeaderValue>)> {
    let matcher = hyper_util::client::proxy::matcher::Matcher::from_env();
    let intercept = matcher.intercept(uri)?;
    (intercept.uri().scheme_str() == Some("http"))
        .then(|| (intercept.uri().clone(), intercept.basic_auth().cloned()))
}

/// Puts the connection's OIDC `id-token` on every request, refreshing it first when it is about to expire.
#[derive(Clone)]
pub struct OidcLayer(pub Arc<OidcAuth>);

impl<S> tower::Layer<S> for OidcLayer {
    type Service = OidcService<S>;

    fn layer(&self, inner: S) -> Self::Service {
        OidcService {
            inner,
            auth: Arc::clone(&self.0),
        }
    }
}

#[derive(Clone)]
pub struct OidcService<S> {
    inner: S,
    auth: Arc<OidcAuth>,
}

impl<S, B> tower::Service<Request<B>> for OidcService<S>
where
    S: tower::Service<Request<B>, Error = tower::BoxError> + Clone + Send + 'static,
    S::Future: Send + 'static,
    B: Send + 'static,
{
    type Response = S::Response;
    type Error = tower::BoxError;
    type Future = BoxFuture<'static, Result<S::Response, tower::BoxError>>;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        self.inner.poll_ready(cx)
    }

    fn call(&mut self, mut request: Request<B>) -> Self::Future {
        // The service that was polled ready goes into the future; a clone stays for the next call.
        let clone = self.inner.clone();
        let mut inner = std::mem::replace(&mut self.inner, clone);
        let auth = Arc::clone(&self.auth);
        Box::pin(async move {
            let token = auth.id_token().await?;
            let mut value = HeaderValue::from_str(&format!("Bearer {}", token.expose_secret()))
                .map_err(|_| OidcError::new("the OIDC id-token cannot be sent in a header"))?;
            value.set_sensitive(true);
            request.headers_mut().insert(header::AUTHORIZATION, value);
            inner.call(request).await
        })
    }
}

#[cfg(test)]
#[path = "oidc/tests.rs"]
mod tests;
