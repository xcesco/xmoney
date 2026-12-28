import { Injectable, computed, effect, inject, signal } from '@angular/core';

import { Language, TranslationKey, translate } from './i18n';
import { UI_STORAGE, UiStorage } from './ui-storage';

const LANG_STORAGE_KEY = 'xmoney.language';
const THEME_STORAGE_KEY = 'xmoney.theme';
export const DARK_THEME_CLASS = 'dark-theme';

/** `system` follows the OS preference (`prefers-color-scheme`). */
export type ThemeMode = 'light' | 'dark' | 'system';

const THEME_MODES: readonly ThemeMode[] = ['light', 'dark', 'system'];

export const THEME_MODE_ORDER: readonly ThemeMode[] = THEME_MODES;

function readStoredLanguage(storage: UiStorage): Language {
  return storage.get(LANG_STORAGE_KEY) === 'en' ? 'en' : 'it';
}

/**
 * Reads the persisted theme mode. Values written before Task 005 were
 * only `'dark'`/`'light'`; anything else (including a missing key)
 * resolves to `'system'`.
 */
function readStoredThemeMode(storage: UiStorage): ThemeMode {
  const stored = storage.get(THEME_STORAGE_KEY);
  return stored === 'dark' || stored === 'light' ? stored : 'system';
}

function readSystemDark(): boolean {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

/**
 * User preferences (language and theme), signal-based and persisted
 * through the [[UiStorage]] port (ADR-017 — `localStorage` today, a
 * native store in a future desktop build).
 *
 * The theme has three modes — light, dark and **system** (follows the OS
 * preference). The effective theme is applied by toggling the `dark-theme`
 * class on the document element, which the global stylesheet keys off; the
 * language is mirrored onto `<html lang>` for accessibility.
 */
@Injectable({ providedIn: 'root' })
export class SettingsService {
  private readonly storage = inject(UI_STORAGE);

  readonly language = signal<Language>(readStoredLanguage(this.storage));

  /** The user's theme preference (persisted). */
  readonly themeMode = signal<ThemeMode>(readStoredThemeMode(this.storage));

  /** Live OS preference; only consulted while `themeMode() === 'system'`. */
  private readonly systemDark = signal(readSystemDark());

  /** The *effective* dark-theme state (what `dark-theme` on `<html>` means). */
  readonly darkTheme = computed(
    () => this.themeMode() === 'dark' || (this.themeMode() === 'system' && this.systemDark()),
  );

  /**
   * Translates `key` in the current language, optionally substituting
   * `{name}`-style placeholders via `params`. Calling it from a template
   * tracks the `language` signal automatically.
   */
  t(key: TranslationKey, params?: Readonly<Record<string, string>>): string {
    return translate(this.language(), key, params);
  }

  constructor() {
    // Follow OS preference changes while in `system` mode.
    try {
      window
        .matchMedia('(prefers-color-scheme: dark)')
        .addEventListener('change', (event) => this.systemDark.set(event.matches));
    } catch {
      // Older engines without addEventListener on MediaQueryList: the
      // system preference is read once at construction.
    }

    effect(() => {
      const lang = this.language();
      this.storage.set(LANG_STORAGE_KEY, lang);
      document.documentElement.setAttribute('lang', lang);
    });
    effect(() => {
      const mode = this.themeMode();
      this.storage.set(THEME_STORAGE_KEY, mode);
      document.documentElement.classList.toggle(DARK_THEME_CLASS, this.darkTheme());
    });
  }

  setLanguage(language: Language): void {
    this.language.set(language);
  }

  setThemeMode(mode: ThemeMode): void {
    this.themeMode.set(mode);
  }

  /** light → dark → system → light (used by the top-bar quick toggle). */
  cycleThemeMode(): void {
    const index = THEME_MODES.indexOf(this.themeMode());
    this.themeMode.set(THEME_MODES[(index + 1) % THEME_MODES.length]);
  }
}