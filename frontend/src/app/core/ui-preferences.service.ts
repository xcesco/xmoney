import {
  EnvironmentInjector,
  Injectable,
  WritableSignal,
  effect,
  inject,
  signal,
} from '@angular/core';

import { UI_STORAGE, UiStorage } from './ui-storage';

/**
 * Persisted UI preferences (ADR-017): the generic mechanism behind
 * interface settings such as the accounts page's *hide closed* filter.
 *
 * A preference is a **signal** seeded from the [[UiStorage]] port and
 * written back on every change — components keep binding signals, the
 * storage adapter is invisible to them. Values are JSON-encoded; a
 * corrupt or wrong-typed entry falls back to the default instead of
 * breaking the page.
 *
 * Keys are namespaced by the caller (`accounts.hideClosed`); the
 * legacy shell keys (`xmoney.language`, `xmoney.theme`,
 * `xmoney.sidebar`) keep their historical names and encodings so
 * existing preferences survive the refactor.
 */
@Injectable({ providedIn: 'root' })
export class UiPreferencesService {
  private readonly storage: UiStorage = inject(UI_STORAGE);
  private readonly injector = inject(EnvironmentInjector);

  /**
   * Returns a writable signal persisted under `key`: reads the stored
   * value once (falling back to `fallback` when absent, unreadable or
   * failing `validate`) and writes every subsequent value back.
   *
   * Call it from an injection context (field initialisers qualify).
   * The write-back effect is anchored to **this service's** injector,
   * not the caller's: a component-scoped effect (the naive
   * `effect()` inside a lazy route component) never flushed in the
   * browser under zoneless change detection — caught by the e2e
   * reload test, green in vitest only because
   * `TestBed.flushEffects()` forces the flush.
   */
  persistedSignal<T>(
    key: string,
    fallback: T,
    options?: { validate?: (value: unknown) => value is T },
  ): WritableSignal<T> {
    const value = signal<T>(this.read(key, fallback, options?.validate));
    this.injector.runInContext(() => {
      effect(() => {
        this.storage.set(key, JSON.stringify(value()));
      });
    });
    return value;
  }

  /** Reads `key`, JSON-decoding it; any failure yields `fallback`. */
  private read<T>(key: string, fallback: T, validate?: (value: unknown) => value is T): T {
    const stored = this.storage.get(key);
    if (stored === null) return fallback;
    try {
      const parsed: unknown = JSON.parse(stored);
      return validate && !validate(parsed) ? fallback : (parsed as T);
    } catch {
      return fallback;
    }
  }
}