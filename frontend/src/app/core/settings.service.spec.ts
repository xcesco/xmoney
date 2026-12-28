import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';

import { SettingsService, DARK_THEME_CLASS } from './settings.service';

type MediaQueryListener = (event: { matches: boolean }) => void;

/** Stubs `window.matchMedia` and captures the OS-preference listener. */
function stubMatchMedia(dark: boolean): { listeners: MediaQueryListener[] } {
  const listeners: MediaQueryListener[] = [];
  const stub = {
    matches: dark,
    addEventListener: (_type: string, listener: MediaQueryListener) => listeners.push(listener),
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  };
  Object.defineProperty(window, 'matchMedia', { value: () => stub, writable: true });
  return { listeners };
}

describe('SettingsService', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.classList.remove(DARK_THEME_CLASS);
    document.documentElement.removeAttribute('lang');
    stubMatchMedia(false);
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
  });

  it('defaults to Italian and the system theme mode', () => {
    const service = TestBed.inject(SettingsService);
    expect(service.language()).toBe('it');
    expect(service.themeMode()).toBe('system');
    expect(service.t('nav.dashboard')).toBe('Dashboard');
  });

  it('switches language and translates', () => {
    const service = TestBed.inject(SettingsService);
    service.setLanguage('en');
    expect(service.language()).toBe('en');
    expect(service.t('nav.dashboard')).toBe('Dashboard');
    service.setLanguage('it');
    expect(service.t('nav.explorer')).toBe('Esplora database');
  });

  it('persists language in localStorage', () => {
    const service = TestBed.inject(SettingsService);
    service.setLanguage('en');
    TestBed.flushEffects();
    expect(localStorage.getItem('xmoney.language')).toBe('en');
  });

  it('applies and persists the dark theme mode', () => {
    const service = TestBed.inject(SettingsService);
    service.setThemeMode('dark');
    TestBed.flushEffects();
    expect(document.documentElement.classList.contains(DARK_THEME_CLASS)).toBe(true);
    expect(localStorage.getItem('xmoney.theme')).toBe('dark');

    service.setThemeMode('light');
    TestBed.flushEffects();
    expect(document.documentElement.classList.contains(DARK_THEME_CLASS)).toBe(false);
    expect(localStorage.getItem('xmoney.theme')).toBe('light');
  });

  it('cycles the theme mode light → dark → system → light', () => {
    const service = TestBed.inject(SettingsService);
    service.setThemeMode('light');
    service.cycleThemeMode();
    expect(service.themeMode()).toBe('dark');
    service.cycleThemeMode();
    expect(service.themeMode()).toBe('system');
    service.cycleThemeMode();
    expect(service.themeMode()).toBe('light');
  });

  it('follows the OS preference while in system mode', () => {
    const { listeners } = stubMatchMedia(true);
    const service = TestBed.inject(SettingsService);
    service.setThemeMode('system');
    TestBed.flushEffects();
    expect(service.darkTheme()).toBe(true);

    listeners[0]({ matches: false });
    TestBed.flushEffects();
    expect(service.darkTheme()).toBe(false);

    // A forced light/dark mode ignores the OS preference.
    service.setThemeMode('light');
    listeners[0]({ matches: true });
    expect(service.darkTheme()).toBe(false);
  });

  it('mirrors the language onto <html lang>', () => {
    const service = TestBed.inject(SettingsService);
    service.setLanguage('en');
    TestBed.flushEffects();
    expect(document.documentElement.getAttribute('lang')).toBe('en');
  });

  it('restores persisted preferences on construction', () => {
    localStorage.setItem('xmoney.language', 'en');
    localStorage.setItem('xmoney.theme', 'dark');
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
    const service = TestBed.inject(SettingsService);
    expect(service.language()).toBe('en');
    expect(service.themeMode()).toBe('dark');
    expect(service.darkTheme()).toBe(true);
  });

  it('migrates unknown stored theme values to system', () => {
    localStorage.setItem('xmoney.theme', 'neon');
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
    const service = TestBed.inject(SettingsService);
    expect(service.themeMode()).toBe('system');
  });
});