# Task 013 — Authentication & security — final report

**Scope.** The stack is published on the LAN and the owned database
holds personal financial data: the app gains a single-user password
gate (ADR-024). `XMONEY_AUTH_PASSWORD` (trimmed) non-blank enables
it; unset or blank keeps the pre-013 open behaviour. The session is
a stateless signed token (HMAC-SHA256 over the expiry, 7-day TTL) —
no users table, no migration, no secrets file. The frontend gains
the persisted session (ADR-017 port), the bearer interceptor, the
route guard, the login page and the shell logout; the e2e suite and
`smoke.sh` learn to carry the token.

Related: [ADR-024](../architecture/decisions.md),
[functional-coverage.md](../functional-coverage.md),
[ROADMAP.md](../ROADMAP.md).

## 1. Activities performed

### Backend (`xmoney-api`)

- **`src/auth.rs`** (new): `AuthConfig::from_env()` (trims, filters
  blank), `issue()` → `(token, expires_at)` signing the expiry
  string with HMAC-SHA256 (`hmac`/`sha2`/`hex` added to
  `Cargo.toml`), `verify()` (expiry + constant-time signature
  compare), and the `require_auth` middleware: `/health` and
  `/auth/…` stay open, everything else needs a valid
  `Authorization: Bearer …` (401 `unauthenticated` otherwise).
  Three unit tests (roundtrip/tamper, expiry, constant-time eq).
- **`src/state.rs` / `src/lib.rs` / `src/main.rs`**: `AppState.auth:
  Option<AuthConfig>`; the env var is documented and read at boot
  (one `tracing::info!` line, no password in the logs).
- **`src/handlers.rs`**: `LoginInput`/`LoginOutput`/`AuthStatus`
  schemas; `auth_status` (always open) and `auth_login` (wrong
  password → 401 `unauthenticated`; gate off → 409 `auth_disabled`;
  success → token + `expires_at`).
- **`src/errors.rs`**: `ErrorResponse::auth()` constructor; the
  `unauthenticated`/`auth_disabled` status mappings.
- **`src/router.rs`**: `/auth/status` + `/auth/login` routes; the
  `require_auth` layer wraps the whole `/api/v1` nest **only when a
  password is configured**.
- **`src/openapi.rs`**: the `auth` tag, the two paths (utoipa 6
  pattern: `__path_auth_*` imports + bare names in `paths()`) and
  the three schemas.
- **`tests/api.rs`**: three integration tests — disabled mode
  (status, 409 login, open endpoints), enabled mode (401 wrong
  password, token issue, guarded/forged/expired/no-header 401s,
  open `/health` + `/auth/status`), and the gate covering the
  domain + owned write endpoints.

### Frontend

- **`core/auth.service.ts`** (new): the `Session` shape +
  `isSession` validator persisted through `persistedSignal`
  (`xmoney.session`), the `authenticated` computed (epoch
  seconds), the cached `status()` probe (`shareReplay`), `login()`
  (401 → `false`, other errors reject) and `logout()`.
- **`core/auth.interceptor.ts`** / **`core/auth.guard.ts`** (new):
  the bearer attach when the session is live; the guard sends
  unauthenticated visits to `/login` (a failed status probe assumes
  the gate is on).
- **`pages/login/`** (new): the password card (Material form,
  `login-*` testids, `auth.*` i18n it/en), the error state and the
  busy guard.
- **Shell**: the `login` route is the only unguarded one and
  renders bare (`is-bare` hides sidenav/topbar/footer); every other
  route carries `canActivate: [authGuard]`; the settings menu gains
  «Esci» (logout item, `menu-logout` testid).
- **Specs**: `auth.service.spec.ts` (8), `auth.guard.spec.ts` (4),
  `login.component.spec.ts` (3) and the app shell's logout
  describe (2) — 17 new tests, **vitest 240/240** across 22 files.

### Stack, tests, scripts

- **compose.yaml**: `XMONEY_AUTH_PASSWORD` passes through to the
  backend **and** the e2e service; `.env` sets it, `.env.example`
  documents it (blank = open).
- **e2e (`tests/e2e/app.spec.ts`)**: `beforeAll` logs in once via
  the `request` fixture; `beforeEach` seeds `xmoney.session` into
  localStorage through `addInitScript` (runs before the app boots,
  on every navigation); the 24 raw `page.request` calls carry the
  bearer via a helper. The new **Auth** test drops the seeded
  session (a second init script + a sessionStorage flag), asserts
  the guard redirect, the wrong-password error, the successful
  login and the shell logout — and skips itself when the stack is
  open. **45/45 green.**
- **`capture.mjs`**: the same login + session seeding for the
  screenshot runs (blank password = open, no-op).
- **`scripts/smoke.sh`**: one login fetches the token; `curl` is
  overridden as a shell function attaching the bearer (`command
  curl` inside stays the real binary), so every existing probe
  works unchanged in both modes; four new auth probes (status
  answers, guarded 200 with token / 401 without, wrong password
  401 — or the open-mode 200). **73/73 green.**

## 2. Decisions

See [ADR-024](../architecture/decisions.md): environmental
enablement, stateless HMAC token with a 7-day TTL, two open
endpoints + one guard, client-side logout (revocation deferred),
the ADR-017 persistence for the session, and the test-harness
token plumbing.

## 3. Pitfalls found on the way

- **Axum `nest` strips the prefix**: the middleware inside
  `nest("/api/v1", …)` sees `/auth/status`, not
  `/api/v1/auth/status` — the open-path check must be written
  against the stripped path (the first 401 of the task).
- **happy-dom does not fire implicit form submission** (the Task
  007 trap, again): the login button must be `type="button"` +
  `(click)`, never a submit button inside `(ngSubmit)`.
- **OnPush + a plain field never dirty the view**: the spec set
  `password` on the component instance and the `[disabled]`
  binding stayed stale — the click landed on a still-disabled
  button. The password is now **signal-backed behind a
  getter/setter facade** for ngModel, so the binding re-evaluates
  like every signal consumer (and zoneless CD benefits too).
- **`persistedSignal` write-back lags** (ADR-017 family): the
  storage assertions need `TestBed.flushEffects()` — the auth
  service and login specs hit it twice.
- **Seeding the fake storage before `setup()` wrote to the
  previous test's instance**: the seed now happens inside `setup()`
  (a `seed` parameter), before the first injection.
- **`provideRouter([])` + `router.navigate(['/login'])`** rejects
  (NG04002 unhandled): the specs register a login stub route (and
  the login spec additionally stubs `navigate` itself).
- **ngModel's model→view sync lands a tick later**: the
  wrong-password test's "field cleared" assertion needs
  `vi.waitFor`.
- **e2e init-script ordering**: the auth test's removal script is
  registered *after* the seed script (scripts run in registration
  order) and guarded by a sessionStorage flag so the post-login
  navigation does not wipe the session the login persisted.
- **Material 21**: the flat button is `<button mat-flat-button>`
  (the `MatButton` directive) — a `<mat-flat-button>` element is
  NG8001/NG8113.
- **utoipa 6** (known pattern): `__path_auth_login`/
  `__path_auth_status` imports **and** the bare names in
  `paths()`.

## 4. Verification

| Suite | Result |
|---|---|
| `cargo test --workspace` | **107 passed** (3 new auth unit + 3 new api integration tests included) |
| `npm test` (vitest) | **240/240** across 22 files (17 new) |
| `docker compose --profile e2e run --rm xmoney-e2e` | **45/45 passed** (the new Auth test included) |
| `bash scripts/smoke.sh` | **73 passed, 0 failed** (auth mode + checksum unchanged) |
| Source database | SHA-256 `ec0e54ce…4ee167c9` unchanged |

Both modes verified live: with `XMONEY_AUTH_PASSWORD` set the LAN
deployment shows the login page and every guarded endpoint 401s
without the bearer; blanking the variable restores the open
behaviour (the smoke suite and the auth e2e test adapt).