/**
 * Build-time platform switch (issue #2 — Strategy B).
 *
 * The Tauri desktop build defines the global `__XMY_DESKTOP__` (the
 * `desktop` configuration in angular.json — Tauri's
 * `beforeBuildCommand` runs `ng build --configuration desktop`). The
 * web build leaves the identifier undefined; the `typeof` guard keeps
 * the reference legal in both bundles.
 *
 * Only two boundaries may branch on it: the API transport
 * (`app.config.ts` swaps `ApiService` for `TauriApiService`) and the
 * auth mode (`auth.service.ts` — the desktop edition runs under the
 * local OS user, so there is no password gate to probe). Everything
 * else injects the concrete services and never knows which edition
 * it runs in.
 */
declare const __XMY_DESKTOP__: boolean;

/** True only in the Tauri desktop build. */
export const IS_DESKTOP: boolean =
  typeof __XMY_DESKTOP__ !== 'undefined' && __XMY_DESKTOP__ === true;