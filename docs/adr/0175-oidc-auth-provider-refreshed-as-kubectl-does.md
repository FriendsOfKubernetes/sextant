# ADR-0175: The kubeconfig's `oidc` auth provider refreshed as kubectl does

## Status

Accepted

## Context

#429: with a kubeconfig whose user signs in through `auth-provider: oidc` (Keycloak, an `id-token` of five minutes
and a `refresh-token`), Sextant worked until the `id-token` expired and then every request failed (`oidc: token is
expired`; a shell showed 403, the status the API server gave the websocket upgrade), while kubectl kept working.

kube-client is built without its `oidc` feature, and then it sends the provider's `id-token` as a fixed bearer token.
Its `oidc` feature refreshes, but it requires `client-secret` (a public client, common for kubectl, has none), trusts
only the system's root certificates (`idp-certificate-authority`/`-data` are ignored) and never goes through a proxy.
client-go's provider (`plugin/pkg/client/auth/oidc/oidc.go`) needs only `idp-issuer-url`, `client-id` and
`refresh-token`, trusts the kubeconfig's certificate authority instead of the system's when it names one, and goes
through the environment's proxy.

## Decision

Sextant refreshes the provider itself (`crates/sextant-core/src/kubeconfig/oidc.rs`):

- Every client built from a kubeconfig (`cluster::open_checked_client`, the drain's eviction client) takes the
  context's `oidc` provider out before kube reads the kubeconfig (`take_provider`) and puts the token on each request
  through a tower layer under the retry layer (`OidcLayer`), so a repeat gets a fresh token too.
- The stored `id-token` is sent while its `exp` is more than 10 s away (`SKEW`); otherwise the `refresh-token` goes to
  the token endpoint of `<idp-issuer-url>/.well-known/openid-configuration` (`grant_type=refresh_token`), the client's
  credentials in a Basic header first and as form fields when refused (golang.org/x/oauth2's auto-detection, the
  style that worked kept), `client_secret` only when there is one. The answer's `id_token` is used from then on, and
  a `refresh_token` in it replaces the old one (Keycloak's rotation). One refresh at a time per connection.
- The identity provider is reached over HTTPS (plain HTTP only to a loopback address, for the issuer and the token
  endpoint alike), trusting `idp-certificate-authority-data` or `idp-certificate-authority` alone when given and the
  system's certificates (`rustls-platform-verifier`, as kube's own) otherwise, through the environment's `http://`
  proxy (`HTTPS_PROXY`/`ALL_PROXY` minus `NO_PROXY`), 30 s and 1 MiB per answer.
- A failure is `unauthorized` with a sentence for the user that says what to do; it carries the provider's own
  `error`/`error_description` (clipped) and the issuer's host, never a token, a secret or an answer body.

Not chosen: kube-client's `oidc` feature, for the three differences above.

## Consequences

- An OIDC connection keeps working for as long as its refresh token is valid, as in kubectl.
- Unlike kubectl, the new tokens stay in memory: Sextant never writes a kubeconfig on its own (ADR-0084). A new
  connection starts from the file's tokens again. Where the identity provider revokes a refresh token once it is used
  (Keycloak's "Revoke Refresh Token"), Sextant's refresh makes the token in the file stale, so kubectl (or the next
  connection) has to sign in again; with rotation off, the default, both keep working.
- The drain's eviction client refreshes on its own, from the file's tokens.
- Sextant contacts the identity provider named in the kubeconfig, which it did not before; only that host, only for
  discovery and tokens.
