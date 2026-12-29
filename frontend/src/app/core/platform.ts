import { InjectionToken } from '@angular/core';

/**
 * Build-time platform switch (issue #2 — Strategy B).
 *
 * The Tauri desktop build defines the global `__XMY_DESKTOP__` (the
 * `desktop` configuration in angular.json — Tauri's
 * `beforeBuildCommand` runs `ng build --configuration desktop`). The
 * web build leaves the identifier undefined; the `typeof` guard keeps
 * the reference legal in both bundles.
 *
 * Only three boundaries may branch on it: the API transport
 * (`app.config.ts` swaps `ApiService` for `TauriApiService`), the
 * auth mode (`auth.service.ts` — the desktop edition runs under the
 * local OS user, so there is no password gate to probe) and the
 * context-menu scope (`CONTEXT_MENU_ENABLED` below, whose factory
 * reads the flag). Everything else injects the concrete services
 * (or the token) and never reads the constant directly.
 */
declare const __XMY_DESKTOP__: boolean;

/** True only in the Tauri desktop build. */
export const IS_DESKTOP: boolean =
  typeof __XMY_DESKTOP__ !== 'undefined' && __XMY_DESKTOP__ === true;

/**
 * Issue #39 (D14): gates the XMoney row context menu. The default
 * reads `IS_DESKTOP` — the installed app replaces the generic WebView2
 * right-click menu with contextual row actions, while the web bundle
 * keeps the browser menu untouched. Specs override the token (the
 * `UI_STORAGE` pattern); the e2e stack serves the web bundle, so it
 * asserts the web side and the installed app keeps a manual checklist.
 */
export const CONTEXT_MENU_ENABLED = new InjectionToken<boolean>(
  'xmoney.CONTEXT_MENU_ENABLED',
  { factory: () => IS_DESKTOP },
);