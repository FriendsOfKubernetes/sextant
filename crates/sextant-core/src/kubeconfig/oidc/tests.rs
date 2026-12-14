use std::collections::HashMap;

use super::*;
use crate::fake_api::{FakeApi, Reply, Request as FakeRequest};

const API_VERSIONS: &str =
    r#"{"kind":"APIVersions","versions":["v1"],"serverAddressByClientCIDRs":[]}"#;

/// A JWT whose payload is `{"exp": <now + seconds>, "n": <name>}`; the signature is not checked by anyone here.
fn jwt(name: &str, seconds_from_now: i64) -> String {
    let exp = Timestamp::now().as_second() + seconds_from_now;
    let enc = |v: &str| base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(v);
    format!(
        "{}.{}.c2ln",
        enc(r#"{"alg":"RS256"}"#),
        enc(&format!(r#"{{"exp":{exp},"n":"{name}"}}"#))
    )
}

/// An identity provider: discovery at the issuer, a token endpoint that answers `token` (a function of the request).
async fn provider(token: impl Fn(&FakeRequest) -> Reply + Send + Sync + 'static) -> FakeApi {
    let base: Arc<std::sync::OnceLock<String>> = Arc::default();
    let base_in = Arc::clone(&base);
    let idp = FakeApi::start(move |req| match req.path.as_str() {
        "/realms/k8s/.well-known/openid-configuration" => Reply::json(
            200,
            format!(
                r#"{{"issuer":"{0}/realms/k8s","token_endpoint":"{0}/realms/k8s/token"}}"#,
                base_in.get().expect("set before any request")
            ),
        ),
        "/realms/k8s/token" => token(req),
        _ => Reply::not_found(),
    })
    .await;
    base.set(idp.url().trim_end_matches('/').to_owned())
        .unwrap();
    idp
}

fn issuer(idp: &FakeApi) -> String {
    format!("{}/realms/k8s", idp.url().trim_end_matches('/'))
}

fn auth(pairs: &[(&str, &str)]) -> OidcAuth {
    let config: HashMap<String, String> = pairs
        .iter()
        .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
        .collect();
    OidcAuth::from_config(&config).unwrap()
}

fn form(req: &FakeRequest) -> HashMap<String, String> {
    form_urlencoded::parse(&req.body).into_owned().collect()
}

fn tokens(id_token: &str, refresh_token: Option<&str>) -> Reply {
    let refresh = refresh_token.map_or(String::new(), |r| format!(r#","refresh_token":"{r}""#));
    Reply::json(
        200,
        format!(r#"{{"id_token":"{id_token}","token_type":"Bearer"{refresh}}}"#),
    )
}

#[tokio::test]
async fn a_valid_id_token_is_used_without_asking_the_provider() {
    let idp = provider(|_| tokens("never", None)).await;
    let token = jwt("stored", 300);
    let auth = auth(&[
        ("id-token", &token),
        ("refresh-token", "r1"),
        ("idp-issuer-url", &issuer(&idp)),
        ("client-id", "kubernetes"),
    ]);
    assert_eq!(auth.id_token().await.unwrap().expose_secret(), token);
    assert!(idp.requests().is_empty());
}

#[tokio::test]
async fn an_expired_id_token_is_refreshed_once_and_a_rotated_refresh_token_is_kept() {
    let fresh = jwt("fresh", 300);
    let fresh_in = fresh.clone();
    let idp = provider(move |req| {
        let refresh = form(req).get("refresh_token").cloned().unwrap_or_default();
        tokens(&fresh_in, Some(&format!("{refresh}-next")))
    })
    .await;
    let auth = auth(&[
        ("id-token", &jwt("old", -60)),
        ("refresh-token", "r1"),
        ("idp-issuer-url", &issuer(&idp)),
        ("client-id", "kubernetes"),
        ("client-secret", "s3cret"),
    ]);
    assert_eq!(auth.id_token().await.unwrap().expose_secret(), fresh);
    assert_eq!(auth.id_token().await.unwrap().expose_secret(), fresh);
    assert_eq!(idp.count("/realms/k8s/token"), 1);
    let request = &idp.requests()[1];
    assert_eq!(request.method, "POST");
    assert_eq!(form(request)["grant_type"], "refresh_token");
    assert_eq!(form(request)["refresh_token"], "r1");
    // With a secret the credentials go in a Basic header first, as golang.org/x/oauth2 tries them.
    let basic = base64::engine::general_purpose::STANDARD.encode("kubernetes:s3cret");
    assert_eq!(request.header("authorization"), format!("Basic {basic}"));
    assert_eq!(
        auth.state
            .lock()
            .await
            .refresh_token
            .as_ref()
            .unwrap()
            .expose_secret(),
        "r1-next"
    );
}

#[tokio::test]
async fn a_token_that_expires_within_the_skew_is_refreshed() {
    let idp = provider(|_| tokens(&jwt("fresh", 300), None)).await;
    let auth = auth(&[
        ("id-token", &jwt("old", 5)),
        ("refresh-token", "r1"),
        ("idp-issuer-url", &issuer(&idp)),
        ("client-id", "kubernetes"),
    ]);
    auth.id_token().await.unwrap();
    assert_eq!(idp.count("/realms/k8s/token"), 1);
}

#[tokio::test]
async fn a_public_client_falls_back_to_form_fields_without_a_secret() {
    let idp = provider(|req| {
        if !req.header("authorization").is_empty() {
            return Reply::json(401, r#"{"error":"unauthorized_client"}"#);
        }
        tokens(&jwt("fresh", 300), None)
    })
    .await;
    let auth = auth(&[
        ("id-token", &jwt("old", -60)),
        ("refresh-token", "r1"),
        ("idp-issuer-url", &issuer(&idp)),
        ("client-id", "kubectl"),
    ]);
    auth.id_token().await.unwrap();
    let posts: Vec<_> = idp
        .requests()
        .into_iter()
        .filter(|r| r.method == "POST")
        .collect();
    assert_eq!(posts.len(), 2);
    let fields = form(&posts[1]);
    assert_eq!(fields["client_id"], "kubectl");
    assert!(!fields.contains_key("client_secret"));
    // The style that worked is remembered: the next refresh sends form fields only.
    auth.state.lock().await.id_token = Some(jwt("old", -60).into());
    auth.id_token().await.unwrap();
    assert_eq!(idp.count("/realms/k8s/token"), 3);
}

#[tokio::test]
async fn a_refused_refresh_says_why_without_any_token_or_secret() {
    let idp = provider(|_| {
        Reply::json(
            400,
            r#"{"error":"invalid_grant","error_description":"Token is not active","id_token":"leak"}"#,
        )
    })
    .await;
    let auth = auth(&[
        ("id-token", &jwt("old", -60)),
        ("refresh-token", "r3fresh-t0ken"),
        ("idp-issuer-url", &issuer(&idp)),
        ("client-id", "kubernetes"),
        ("client-secret", "s3cret"),
    ]);
    let message = auth.id_token().await.unwrap_err().to_string();
    assert!(
        message.contains("invalid_grant: Token is not active"),
        "{message}"
    );
    assert!(message.contains("sign in again"), "{message}");
    for secret in ["r3fresh-t0ken", "s3cret", "leak", "eyJ"] {
        assert!(!message.contains(secret), "{message}");
    }
}

#[tokio::test]
async fn without_a_refresh_token_or_issuer_an_expired_token_asks_to_sign_in_again() {
    let no_refresh = auth(&[("id-token", &jwt("old", -60))]);
    let message = no_refresh.id_token().await.unwrap_err().to_string();
    assert!(message.contains("no refresh-token"), "{message}");
    let no_issuer = auth(&[("id-token", &jwt("old", -60)), ("refresh-token", "r1")]);
    let message = no_issuer.id_token().await.unwrap_err().to_string();
    assert!(
        message.contains("idp-issuer-url and client-id"),
        "{message}"
    );
}

#[test]
fn the_provider_is_reached_over_https_or_loopback_only() {
    assert!(allowed_uri("https://sso.example.com/realms/k8s", "x").is_ok());
    assert!(allowed_uri("http://127.0.0.1:8080/realms/k8s", "x").is_ok());
    assert!(allowed_uri("http://localhost/realms/k8s", "x").is_ok());
    assert!(allowed_uri("http://[::1]:80/", "x").is_ok());
    assert!(allowed_uri("http://sso.example.com/realms/k8s", "x").is_err());
    assert!(allowed_uri("ftp://sso.example.com/", "x").is_err());
}

#[test]
fn a_bad_certificate_authority_is_a_kubeconfig_error() {
    let config = |key: &str, value: &str| -> HashMap<String, String> {
        [("id-token", "x"), (key, value)]
            .into_iter()
            .map(|(k, v)| (k.to_owned(), v.to_owned()))
            .collect()
    };
    let not_base64 = OidcAuth::from_config(&config("idp-certificate-authority-data", "%%%"));
    assert_eq!(not_base64.err().unwrap().code, ErrorCode::Kubeconfig);
    let not_pem = base64::engine::general_purpose::STANDARD.encode("hello");
    let no_certificate = OidcAuth::from_config(&config("idp-certificate-authority-data", &not_pem));
    assert_eq!(no_certificate.err().unwrap().code, ErrorCode::Kubeconfig);
    let missing =
        OidcAuth::from_config(&config("idp-certificate-authority", "/nonexistent/ca.pem"));
    assert_eq!(missing.err().unwrap().code, ErrorCode::Kubeconfig);
}

fn kubeconfig(server: &str, provider_config: &str) -> Kubeconfig {
    let yaml = format!(
        "apiVersion: v1\nkind: Config\nclusters:\n- name: c\n  cluster:\n    server: {server}\n\
         contexts:\n- name: ctx\n  context:\n    cluster: c\n    user: u\n\
         users:\n- name: other\n  user:\n    token: t\n- name: u\n  user:\n    auth-provider:\n      name: oidc\n      config:\n{provider_config}\
         current-context: ctx\n"
    );
    Kubeconfig::from_yaml(&yaml).unwrap()
}

#[test]
fn only_the_oidc_provider_of_the_context_in_use_is_taken() {
    let mut config = kubeconfig(
        "https://k8s.example.com",
        "        id-token: x\n        client-id: k\n",
    );
    let auth = take_provider(&mut config).unwrap();
    assert!(auth.is_some());
    let user = config.auth_infos.iter().find(|a| a.name == "u").unwrap();
    assert!(user.auth_info.as_ref().unwrap().auth_provider.is_none());
    // Taken once: kube sees no provider, so it sends no fixed token.
    assert!(take_provider(&mut config).unwrap().is_none());
    let mut plain = kubeconfig("https://k8s.example.com", "        id-token: x\n");
    plain.auth_infos[1]
        .auth_info
        .as_mut()
        .unwrap()
        .auth_provider
        .as_mut()
        .unwrap()
        .name = "gcp".to_owned();
    assert!(take_provider(&mut plain).unwrap().is_none());
}

#[tokio::test]
async fn a_connection_refreshes_the_token_it_sends_to_the_api_server() {
    let fresh = jwt("fresh", 300);
    let fresh_in = fresh.clone();
    let idp = provider(move |_| tokens(&fresh_in, None)).await;
    let wanted = format!("Bearer {fresh}");
    let api = FakeApi::start(move |req| {
        if req.header("authorization") != wanted {
            return Reply::json(
                401,
                r#"{"kind":"Status","apiVersion":"v1","status":"Failure","message":"Unauthorized","reason":"Unauthorized","code":401}"#,
            );
        }
        match req.path.as_str() {
            "/api" => Reply::json(200, API_VERSIONS),
            _ => Reply::not_found(),
        }
    })
    .await;
    let config = kubeconfig(
        api.url(),
        &format!(
            "        id-token: {}\n        refresh-token: r1\n        idp-issuer-url: {}\n        client-id: kubernetes\n",
            jwt("old", -60),
            issuer(&idp)
        ),
    );
    let (client, _) = crate::cluster::open_checked_client(config).await.unwrap();
    client.list_core_api_versions().await.unwrap();
    assert_eq!(api.count("/api"), 2);
    assert_eq!(idp.count("/realms/k8s/token"), 1);
}

#[tokio::test]
async fn a_connection_whose_token_cannot_be_refreshed_is_unauthorized_with_the_reason() {
    let idp = provider(|_| Reply::json(400, r#"{"error":"invalid_grant"}"#)).await;
    let api = FakeApi::start(|_| Reply::json(200, API_VERSIONS)).await;
    let config = kubeconfig(
        api.url(),
        &format!(
            "        id-token: {}\n        refresh-token: r1\n        idp-issuer-url: {}\n        client-id: kubernetes\n",
            jwt("old", -60),
            issuer(&idp)
        ),
    );
    let Err(err) = crate::cluster::open_checked_client(config).await else {
        panic!("connected without a token")
    };
    assert_eq!(err.code, ErrorCode::Unauthorized);
    assert!(err.message.contains("invalid_grant"), "{}", err.message);
    assert_eq!(api.count("/api"), 0);
}
