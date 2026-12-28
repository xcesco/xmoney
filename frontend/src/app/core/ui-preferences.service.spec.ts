import { TestBed } from '@angular/core/testing';

import { LocalUiStorage, UI_STORAGE, UiStorage } from './ui-storage';
import { UiPreferencesService } from './ui-preferences.service';

/** In-memory adapter: the "future desktop store" in miniature. */
class MemoryStorage implements UiStorage {
  readonly entries = new Map<string, string>();

  get(key: string): string | null {
    return this.entries.has(key) ? (this.entries.get(key) as string) : null;
  }

  set(key: string, value: string): void {
    this.entries.set(key, value);
  }

  remove(key: string): void {
    this.entries.delete(key);
  }
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function setup(storage: UiStorage = new MemoryStorage()) {
  TestBed.configureTestingModule({
    providers: [{ provide: UI_STORAGE, useValue: storage }],
  });
  return {
    prefs: TestBed.inject(UiPreferencesService),
    storage: storage as MemoryStorage,
  };
}

function signalOf(
  prefs: UiPreferencesService,
  key: string,
  fallback: boolean,
  validate?: (value: unknown) => value is boolean,
) {
  // `persistedSignal` creates an effect: it needs an injection context.
  return TestBed.runInInjectionContext(() => prefs.persistedSignal(key, fallback, validate && { validate }));
}

describe('UiPreferencesService (ADR-017)', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  it('the default token provides the localStorage adapter', () => {
    TestBed.configureTestingModule({});
    expect(TestBed.inject(UI_STORAGE)).toBeInstanceOf(LocalUiStorage);
  });

  it('seeds the signal from the adapter (JSON-decoded)', () => {
    const storage = new MemoryStorage();
    storage.set('accounts.hideClosed', 'true');
    const { prefs } = setup(storage);

    expect(signalOf(prefs, 'accounts.hideClosed', false)()).toBe(true);
  });

  it('writes every subsequent value back, JSON-encoded', () => {
    const { prefs, storage } = setup();
    const pref = signalOf(prefs, 'accounts.hideClosed', false);

    pref.set(true);
    TestBed.flushEffects();
    expect(storage.entries.get('accounts.hideClosed')).toBe('true');

    pref.set(false);
    TestBed.flushEffects();
    expect(storage.entries.get('accounts.hideClosed')).toBe('false');
  });

  it('round-trips through a fresh service reading the same adapter', () => {
    const storage = new MemoryStorage();
    const first = setup(storage);
    signalOf(first.prefs, 'accounts.hideClosed', false).set(true);
    TestBed.flushEffects();

    TestBed.resetTestingModule();
    const second = setup(storage);
    expect(signalOf(second.prefs, 'accounts.hideClosed', false)()).toBe(true);
  });

  it('falls back when the key is absent', () => {
    const { prefs } = setup();
    expect(signalOf(prefs, 'accounts.hideClosed', false)()).toBe(false);
  });

  it('falls back on corrupt JSON instead of breaking the page', () => {
    const storage = new MemoryStorage();
    storage.set('accounts.hideClosed', '{not json');
    const { prefs } = setup(storage);

    expect(signalOf(prefs, 'accounts.hideClosed', false)()).toBe(false);
  });

  it('falls back when the stored value fails validation', () => {
    const storage = new MemoryStorage();
    storage.set('accounts.hideClosed', '"yes"'); // a string, not a boolean
    const { prefs } = setup(storage);

    expect(signalOf(prefs, 'accounts.hideClosed', false, isBoolean)()).toBe(false);
    // Without the validator the same entry is trusted (typed JSON passthrough).
    expect(signalOf(prefs, 'accounts.hideClosed', false)()).toBe('yes');
  });

  it('uses the injected adapter, never localStorage directly', () => {
    const { prefs } = setup();
    signalOf(prefs, 'accounts.hideClosed', false).set(true);
    TestBed.flushEffects();

    // The default adapter writes to localStorage; this one must not.
    expect(localStorage.getItem('accounts.hideClosed')).toBeNull();
  });
});