<!-- autopilot:start -->
# Sextant — a Kubernetes desktop client (Rust/Tauri 2 + React/TS, a Lens analogue) for developers and SREs, with a built-in MCP server for AI agents

## Commands

First of all: `export PATH="$HOME/.cargo/bin:$HOME/.local/bin:$PATH"`. Run everything below from the repository root.

- Install: `npm ci`
- Frontend bundle (the `sextant` crate embeds `dist/`): `npm run build`
- Everything at once (CI does the same): `npm run check` — file-name case collisions, `check:version`, `check:packaging` (package-manager manifests rendered from a fixture release), `check:extension-docs` (each of Sextant's own extensions documented by `extensions/README.md`'s structure), fmt, clippy `-D warnings`, `scripts/check-core-deps.mjs`, Rust tests, TS type check against Rust, tsc (+ `e2e/`), eslint, vitest, `npm run sdk:check`. Green: Rust 1927 tests, vitest 3932, SDK 2559.
- Run: `npm run tauri dev` (Vite on 1420, `strictPort`)
- Installers: `npm run tauri build` — needs the updater signing key (see `docs/agents/release.md`); without the key: `npm run tauri build -- --config '{"bundle":{"createUpdaterArtifacts":false}}'`. Binary without a bundle: `npm run tauri -- build --debug --no-bundle` → `target/debug/sextant`
- Trap: `npm run check` rebuilds `target/debug/sextant` WITHOUT the embedded frontend. e2e copes by itself: its own build stamps the binary (`target/debug/sextant.e2e-stamp`, size + mtime, `e2e/build.ts`), and with `SEXTANT_E2E_SKIP_BUILD=1` a missing or mismatched stamp makes it rebuild (it logs why). Before running the binary by hand, run `npm run build && npm run tauri -- build --debug --no-bundle` again.
- On a loaded machine vitest can fail on its 5-second timeouts (`src/features/logs/logs.test.tsx` first): `npx vitest run --maxWorkers=4`.
- Version in all manifests: `npm run check:version`; match with the release tag: `node scripts/check-version.mjs --tag vX.Y.Z`
- One test: `cargo test -p sextant-core <name>` · `cargo test -p sextant <name>` · `npx vitest run <file>`
- Regenerate TS types from Rust: `npm run gen:types`; then copy the ones the SDK shares into `sdk/src/generated/`: `npm run sdk:sync-types` (`sdk/test/generated.test.ts` fails on drift)
- Extension SDK (build, pack, run backends): `npm run sdk:check`; the rest in `docs/agents/extensions.md`
- Test cluster (`scripts/test-cluster.sh up|kubeconfig|down`, flags `--prometheus`, `--gitops`, `--gateway`, `--victoria-metrics`), the load fixture, core/GitOps integration tests, e2e (`SEXTANT_E2E_SKIP_BUILD=1 npm run e2e`), memory measurement and README demos: `docs/agents/testing.md`

## Where things are

- Architecture, data flow, module boundaries, registries, conventions (including the MCP server, agent access, cloud sources, node shell): `docs/architecture.md`
- Decisions and their reasons: `docs/adr/` (0001–0177); what each one decided and where its code is: `docs/agents/adr-index.md`; glossary of the domain: `CONTEXT.md`
- Core (kubeconfig, discovery, watch, actions, logs, exec, port-forward, metrics, Helm, settings, extensions): `crates/sextant-core/src/`; its integration tests: `crates/sextant-core/tests/<feature>.rs` + `crates/sextant-core/tests/common/mod.rs` (also the GitOps helpers: `GITOPS_ENV`, `gitops_cluster`, `connected`, `wait_until`); core unit tests without a cluster talk to the fake API server `crates/sextant-core/src/fake_api.rs` (`#[cfg(test)]`: `FakeApi::start(|req| Reply…)`, `connected_to(url)`)
- Tauri layer: commands `src-tauri/src/commands/<feature>.rs`, registration of all commands and plugins (including the updater) — `src-tauri/src/lib.rs`, state and closing of subscriptions — `src-tauri/src/state.rs`, PTY — `src-tauri/src/pty.rs`, window and exit — `src-tauri/src/window.rs`, plugin permissions — `src-tauri/capabilities/`; a test for every command — `src-tauri/tests/commands.rs`
- Frontend bridge to the backend: `src/api/` (`commands.ts`, `events.ts`, `stream.ts`, `transport.ts`, `updater.ts`, `mockBackend.ts`); types — `src/api/generated/`
- Features: `src/features/<name>/index.ts` (picked up automatically, `src/app/features.ts`); application updates — `src/features/updates/` (check at startup, Settings section); resource tables and views — `src/resources/`; shell and registries of pages/dock/details — `src/layout/`; UI state — `src/app/store.ts`
- Shared components with no knowledge of Kubernetes (`Button`, `Checkbox`, `Radio`, `Tabs`, `LoadingIndicator`, `Dialog`, `ConfirmDialog`, `ErrorState`, `Badge`, `Age`, `usePopup`, icons from `icons.tsx`: `Icon`, `IconName`, `renderIcon`) — `src/components/` (import from `src/components/index.ts`); resource table — `src/components/Table/`; size tokens and `.btn` — `src/styles/global.css`
- UI strings: `src/locales/<lang>/<namespace>.json` (English is the source; see `docs/agents/ui.md` → UI languages); test cluster and fixtures: `scripts/`; E2E: `e2e/`; CI: `.github/workflows/ci.yml`, `release.yml`

### Topic files (read the one you need before changing that area)

Each holds the area's pointers ("Where things are") and its traps ("Pitfalls"). A new feature's pointer and traps go into its topic file, not here.

| File | Read when touching |
|---|---|
| `docs/agents/testing.md` | bringing up the kind cluster, running integration or e2e tests, measuring memory, recording demos |
| `docs/agents/core.md` | touching `sextant-core`, watches, timeouts, settings fields, kubeconfig sources/edits, cloud clusters, the YAML editor, apply/create/dry runs, known namespaces |
| `docs/agents/shell.md` | terminal panes/snippets/tools, node shell, `kubectl debug`/`cp` equivalents, the image file viewer, anything that downloads |
| `docs/agents/mcp.md` | MCP tools, the guard, agent access rules, the token, the stdio bridge, diagnostic tools |
| `docs/agents/extensions.md` | the extension host, bridge/protocol, manifest fields, permissions, the catalog, backends, problem rules/judges, the SDK |
| `docs/agents/own-extensions.md` | Flux/Argo/GitOps, mesh, Crossplane, Traefik, Contour, OpenShift, k3s, Kueue and the other modules moved to `extensions/`, the GitOps install |
| `docs/agents/ui.md` | the shell, tray/window, palette, table selection/filters/custom columns, saved views, i18n, a11y, icons and buttons, cluster settings tabs |
| `docs/agents/features.md` | problems/notifications, logs, rollouts/restart/set image, Gateway API, TLS, map, RBAC, upgrade, security, fleet, timeline, autoscaling, cleanup, connectivity, Reflector, vcluster, compare |
| `docs/agents/metrics.md` | metrics sources, PromQL, right-sizing, storage usage, cost, Grafana links, Loki, alerts, request metrics, the traffic graph, metrics-server charts |
| `docs/agents/release.md` | bumping the version, the updater, CI on three systems, cutting or rebuilding a release, package-manager manifests |
| `docs/agents/adr-index.md` | looking for the decision behind something, by ADR number or topic |

## Pitfalls

Cross-cutting rules that hold in every area; each area's own traps are in its topic file.

- `target/` bloats to tens of GB (35 GB when checked) because of debug info; for local builds and checks: `CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 npm run check`.
- Integration tests without `SEXTANT_TEST_KUBECONFIG` are silently skipped and count as passed (stderr only says "skipped"); a green `cargo test --workspace` without a cluster proves nothing about the cluster. Tests that stop the kind container (`connect.rs`, `watch.rs`) run only with `SEXTANT_TEST_DOCKER_RESTART=1`.
- The `sextant` crate embeds the built frontend from `dist/`: on a clean clone `npm run build` is needed before `npm run check` (CI does the same).
- Do not edit `src/api/generated/` by hand: `npm run check` compares it with what Rust generates. A type that starts crossing the boundary gets `serde(rename_all = "camelCase")` + `ts-rs`, then `npm run gen:types` and commit the result.
- Command and event names are not part of the generation: when adding a command, edit by hand `src-tauri/src/lib.rs` (`generate_handler!`), `src/api/commands.ts` and `src-tauri/tests/commands.rs`; a typo shows up only in a test or at runtime.
- String literals in JSX are forbidden by eslint (`i18next/no-literal-string`); a string goes through `src/locales/en/<ns>.json`, a field value is built outside JSX. `@tauri-apps/*` outside `src/api/` is forbidden by eslint too (plugins go through `transport.ts`).
- **Every new or changed UI string goes into every language, in the same change** (ADR-0073): `src/locales/locales.test.ts` compares each `src/locales/<lang>/` with `en/` (files, keys, no empty text, the same `{{placeholders}}`, `$t(…)` and tag-like text, exactly the language's CLDR plural forms) and fails `npm run check` otherwise; the runtime English fallback is not a way out. Plurals: English `_one`/`_other`, each language exactly its CLDR categories (ru/uk/pl `_one/_few/_many/_other`, fr/es/it/pt-BR `_one/_many/_other`, zh/ja/ko `_other`), and every form, `_one` included, keeps `{{count}}` (Russian `_one` is also 21); a text for exactly one object without a number is its own key. Never glue keys or fragments into a sentence (`n + " pods"`, `t(a) + t(b)`): one key per sentence, a list as one placeholder joined by `formatList`. Dates and numbers through `src/i18n/format.ts`, never `toLocaleString()` without the UI language. Kubernetes kinds and API terms stay English in every language (`TRANSLATING.md`). A new language is a new directory whose name is a canonical BCP 47 tag that `matchLanguage` maps to itself (the test checks it), plus a row in `TRANSLATING.md`.
- `sextant-core` must not pull in `tauri` and `portable-pty`: OS processes (`helm`, the cloud CLIs) sit behind the `desktop` feature; a violation is caught by `node scripts/check-core-deps.mjs`.
- Streams (watch, logs, terminal, extension watches, GitOps installs, file transfers): the frontend creates the id, `openStream` (`src/api/stream.ts`) creates a Tauri `Channel` (`streamChannel` in `transport.ts`) before `*_start(…, streamId, onEvent)`, and the backend sends with `channel.send` — never as events, which Tauri delivers by `eval` of the inlined payload and WebKit keeps the memory of (ADR-0078); so the backend holds nothing back: the first watch snapshot goes out at once, then batches no more often than every 250 ms (`BATCH_INTERVAL`), logs every 100 ms. Do not add delays and do not start a stream bypassing `openStream`. The id is `[A-Za-z0-9_-]`, ≤128; an id in use or malformed is `invalid` (`check_stream_id`). The page calls `streams_reset` (`resetStreams()`) once on load, and a start that outlived the reset is rejected (`AppState::undo_if_reset`); a `*_start` command registers the subscription in `AppState` before the core works (`start_watch`), otherwise a stop during the start will not interrupt it. A terminal's output goes as raw bytes (`TermChannel` = `Channel<InvokeResponseBody>`, an `ArrayBuffer` in the window; only `exit`/`error` are JSON `TermPayload`s, told apart by `type`, ADR-0078 amendment, #321). A new start command takes `on_event: Channel<Payload>` as its last argument (and an entry for `onEvent` in `later_argument_names_match_the_frontend`, `src-tauri/tests/commands.rs`); in tests `mockBackend` delivers `backend.emit("<prefix>:<streamId>", …)` to it (`STREAM_PREFIXES`), and Rust module tests receive through `events::test_channel`.
- A new subscription, stream or session must live in `AppState` (`src-tauri/src/state.rs`), otherwise `close_cluster` and closing the window will not close it.
- Secret values are stripped in the core (`resources::get::to_json`: values `""`, annotation `sextant.dev/values-hidden`, no last-applied), so they are in neither watch nor `resource_get`. The full value is available only through `secret_value` (one key) and `resource_get_full` (for the editor). `resource_replace`/`resource_apply` reject an object with the marker annotation (`ensure_values_present` in `Document::from_value`) — do not remove that call when editing `mutate.rs`.
- **Inline secret material (ADR-0120, ADR-0121, ADR-0123)**: some kinds hold secrets outside a Secret — a Route's `spec.tls.key`, a BuildConfig's webhook `secret`s, a HelmChart's `valuesContent`/`set`, an InstallPlan's manifests, a k3s/RKE2 node's `node-args`/`node-env` annotations — and the core cannot strip them in `to_json` (the window's YAML view and editor need them). The one table is `crates/sextant-core/src/resources/inline_secrets.rs` = `src/resources/inline-secrets.json` = `src/resources/inlineSecrets.ts` (a test on each side); a new kind or field with a secret goes into all three with its upstream type cited. Every object that leaves for an agent or an extension goes through `hide_inline_secrets` (MCP `compact`, extensions `without_inline_secrets`/`hide_in_watch_update`, dry runs `blank_inline_secrets`) — agents' `get_resource` keeps them only with "Secret values"; the timeline projection keeps their values only as a salted hash and `timeline::save` and `get_recent_changes` drop them by path. A new agent or extension path that returns objects must do the same.
- **Sextant's log (ADR-0151)**: a message for the user's log goes through `sextant_core::applog!` (also to stderr), never a bare `eprintln!` outside tests and `sextant mcp`; write your own sentence and the error kind, never cluster content, a kubeconfig, a credential, a Secret value, the MCP token or an exec plugin's output. Keep the start line in `setup` (a second launch is not a run), "Sextant exited" on `RunEvent::Exit` only, and the panic hook installed first in `run`.
- All kube errors go through `error::kube_error` (it strips exec-plugin secrets); run `helm` only through `HelmCli::command()` (it scrubs `HELM_KUBE*` and `KUBECONFIG`); a real helm is not run in `src-tauri/tests/commands.rs`.
- **Exec auth plugins (ADR-0136)**: every kubeconfig a connection is built from goes through `kubeconfig::exec_mode::without_terminal` first (as `cluster::open_checked_client` and the drain's eviction client do) — no plugin runs interactively, `Always` is refused — and `main` sets `KUBE_RS_UNSTABLE_CREATE_NO_WINDOW` on Windows; a new place that builds a client from a kubeconfig must do the same. Kubeconfig files are never changed for it.
- **OIDC auth provider (ADR-0175)**: every kubeconfig a client is built from also goes through `kubeconfig::oidc::take_provider`, and the client gets its `OidcLayer` (as `cluster::retrying_client` and the drain's eviction client do); otherwise kube sends the `id-token` as a fixed token and the connection dies when it expires (#429). Never write refreshed tokens into a kubeconfig, never put a token, secret or the provider's answer body into an error or a log.
- A feature is wired in only through `src/features/<name>/index.ts` (`import.meta.glob`); a directory without `index.ts` does not reach the app. There are no native checkboxes or radio buttons: use `Checkbox` and `Radio` from `src/components`.
- `TypeScript` is pinned to `~6.0` (a typescript-eslint limit) — do not upgrade blindly.

## Environment

Values are stored nowhere; `.env.example` is only a list of names, and `.env` is not loaded by anything. This build added no new environment variables.

- `SEXTANT_TEST_KUBECONFIG` — path to the admin kubeconfig of the test cluster; enables the integration tests (`crates/sextant-core/tests`, `src-tauri/src/state.rs`) and e2e
- `SEXTANT_TEST_KUBECONFIG_LIMITED` — kubeconfig of the `limited` ServiceAccount (no access to Secrets); defaults to `kubeconfig-limited` next to the admin one
- `SEXTANT_TEST_DIR` — directory of the test cluster files (default `~/.cache/sextant-test`)
- `SEXTANT_TEST_DOCKER_RESTART` — lets tests stop and start the kind container
- `SEXTANT_TEST_GITOPS` — `1` enables the GitOps integration tests (Flux and Argo CD; cluster `scripts/test-cluster.sh up --gitops`); without it they are skipped
- `SEXTANT_E2E_SKIP_BUILD` — e2e uses the ready `target/debug/sextant` if its `sextant.e2e-stamp` (written by e2e's own build) still matches; otherwise it rebuilds
- `SEXTANT_BINDINGS_OUT`, `SEXTANT_BINDINGS_COMMITTED` — directories for `scripts/bindings.mjs` (where ts-rs writes / where the committed files are); default `target/ts-bindings` and `src/api/generated`
- `KUBECONFIG` — the app reads it as a kubeconfig source; in e2e it points only at the test cluster
- `SHELL` — the local terminal's shell (Unix), otherwise `/bin/sh`
- `TAURI_DEV_HOST` — host of the Vite dev server for running on mobile devices
- `CARGO_PROFILE_DEV_DEBUG`, `CARGO_INCREMENTAL` — turn off debug info and incremental builds so `target/` does not grow
- `METRICS_SERVER_URL` — where `scripts/test-cluster.sh` takes the metrics-server manifest from
- `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` — GitHub repository secrets (only in GitHub Actions, `release.yml`): the update signing key and its password; they are not present locally or in `.env.example`

## How Autopilot works here

Builds are run by the `/autopilot` skill. Requirements, the specification and tasks are in `.autopilot/`.
Progress is in `.autopilot/dashboard.html`. A requirement from `manifest.md` can be dropped
only by the user. An interrupted build is resumed by the phrase «продолжи автопилот» (the user types it in Russian; keep it as is).

### Changes without Autopilot

A small bug or a polish after a build is an ordinary session, without a run.

Read first:
1. `.autopilot/PROGRESS.md` — what is unfinished, known bugs, what was agreed with the user.
2. What was changed after the last build — the first row of the table in "Git history".
3. Only if the change touches them: why it is done this way — `docs/adr/`; what the words mean — `CONTEXT.md`;
   what exactly was asked — `manifest.md` in the build folder (named at the top of `PROGRESS.md`).

After the change:
- commit — by the rules in "Git history";
- a line in "Changes without Autopilot" in `PROGRESS.md`: date — what — why;
- a fixed item from "Unfinished" or "Known bugs" — delete it;
- if something was agreed with the user that the next build must not revisit, add a line
  to "Agreed", in the user's words.
- Write ADRs, `docs/architecture.md`, `CONTEXT.md` and this file in English (ADR-0046).

### Git history

Do not read it whole — take a slice for the question:

| Question | Command |
|---|---|
| what was changed after the last build | `git log --oneline "$(git log -1 --format=%h -E --grep='^Autopilot: (build landed|сборка сдана)$')"..HEAD -- . ':(exclude).autopilot'` |
| everything done for a requirement | `git log --oneline --grep="R02"` |
| history of a file | `git log --oneline -10 -- <file>` |
| when code appeared or disappeared | `git log --oneline -S "<fragment>"` |
| why a line is the way it is | `git blame -L <from>,<to> <file>`, then `git show <sha>` |
| what is inside a commit | `git show --stat <sha>` |

A slice longer than ~30 commits — give it to a subagent and take a ten-line digest.

Commits are in English only: the title says what (`fix: one date format`), the body says why, the trailer
`--trailer "Requirements: R02"` if the change touches a requirement from `manifest.md`.
The title `Autopilot: build landed` (in older builds `Autopilot: сборка сдана`, a literal kept for grep) is written only by Autopilot — it is how the last build is found.
Issues, milestones and comments on GitHub are in English only.
<!-- autopilot:end -->
