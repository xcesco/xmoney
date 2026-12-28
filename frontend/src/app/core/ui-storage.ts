import { InjectionToken } from '@angular/core';

/**
 * The UI-preferences storage port (frontend flavour of the project's
 * ports & adapters convention — ADR-002, ADR-017).
 *
 * Today the only adapter is `localStorage` (happy-dom in tests, the
 * webview in a browser). The port exists so a future **desktop build**
 * (Tauri/Electron) can provide a native implementation — e.g. a
 * file-backed store — without any consumer changing: services and
 * components depend on the token, never on the browser API.
 */
export interface UiStorage {
  /** The stored string for `key`, or `null` when absent. */
  get(key: string): string | null;
  /** Stores `value` under `key`. Failures are the adapter's business. */
  set(key: string, value: string): void;
  /** Removes `key` (no-op when absent). */
  remove(key: string): void;
}

/**
 * The default adapter: `localStorage`, degrading to *no persistence*
 * when the engine refuses access (private mode, disabled storage) —
 * preferences then live in memory only, exactly like before this port
 * existed.
 */
export class LocalUiStorage implements UiStorage {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  set(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Storage unavailable: the preference stays in memory.
    }
  }

  remove(key: string): void {
    try {
      localStorage.removeItem(key);
    } catch {
      // See above.
    }
  }
}

/**
 * Inject the desktop (or test) adapter here:
 *
 * ```ts
 * { provide: UI_STORAGE, useClass: MyDesktopStore }
 * ```
 */
export const UI_STORAGE = new InjectionToken<UiStorage>('xmoney.UI_STORAGE', {
  factory: () => new LocalUiStorage(),
});