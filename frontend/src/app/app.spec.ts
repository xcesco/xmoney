import { provideHttpClient } from '@angular/common/http';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideAnimations } from '@angular/platform-browser/animations';
import { provideRouter, Router } from '@angular/router';

import { App } from './app';
import { AuthService } from './core/auth.service';
import { SettingsService } from './core/settings.service';
import { SidebarService } from './core/sidebar.service';

@Component({ template: '' })
class TransactionsStub {}

describe('App shell', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.classList.remove('dark-theme');
    TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideRouter([{ path: 'transactions', component: TransactionsStub }]),
        provideAnimations(),
        provideHttpClient(),
      ],
    });
  });

  function render(): { root: HTMLElement; fixture: ReturnType<typeof TestBed.createComponent<App>> } {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    return { root: fixture.nativeElement as HTMLElement, fixture };
  }

  it('renders the sidebar with the full navigation', () => {
    const { root, fixture } = render();
    expect(root.querySelector('[data-testid="sidebar"]')).toBeTruthy();
    // 9 main sections (EPIC #3 T05 added the portfolio dashboard) +
    // import (issue #1) + database explorer + UI gallery (dev mode).
    expect(root.querySelectorAll('.nav-item').length).toBe(13);
  });

  it('carries no global search in the top bar', () => {
    const { root } = render();
    // The provision was removed outright (phone feedback): neither the
    // text box nor its icon toggle are in the top bar any more.
    expect(root.querySelector('[data-testid="global-search"]')).toBeNull();
    expect(root.querySelector('[data-testid="global-search-toggle"]')).toBeNull();
  });

  it('collapses the sidebar to icons-only and persists the choice', () => {
    const { root, fixture } = render();
    (root.querySelector('[data-testid="sidebar-toggle"]') as HTMLButtonElement).click();
    TestBed.flushEffects();
    fixture.detectChanges();
    expect(root.querySelector('.shell')?.classList.contains('is-collapsed')).toBe(true);
    expect(TestBed.inject(SidebarService).collapsed()).toBe(true);
    expect(localStorage.getItem('xmoney.sidebar')).toBe('1');
  });

  it('cycles the theme light → dark → system from the top bar', () => {
    const { root, fixture } = render();
    const settings = TestBed.inject(SettingsService);
    const button = root.querySelector('[data-testid="theme-cycle"]') as HTMLButtonElement;

    // system → light
    button.click();
    TestBed.flushEffects();
    fixture.detectChanges();
    expect(settings.themeMode()).toBe('light');
    expect(document.documentElement.classList.contains('dark-theme')).toBe(false);

    // light → dark
    button.click();
    TestBed.flushEffects();
    fixture.detectChanges();
    expect(settings.themeMode()).toBe('dark');
    expect(document.documentElement.classList.contains('dark-theme')).toBe(true);
  });

  it('highlights the sidebar entry after a programmatic navigation', async () => {
    // The accounts → transactions deep link calls router.navigate(): under
    // zoneless change detection routerLinkActive went stale, so the
    // highlight is signal-driven (App.activeSegment).
    const { root, fixture } = render();
    await TestBed.inject(Router).navigate(['/transactions']);
    fixture.detectChanges();
    const active = root.querySelector('.nav-item.active');
    expect(active?.getAttribute('href')).toBe('/transactions');
  });

  it('shows breadcrumbs for the current section', () => {
    const { root } = render();
    // The initial URL is "/" which redirects to the dashboard: no crumb.
    const crumbs = root.querySelector('.shell-crumbs');
    expect(crumbs?.textContent).toContain('Home');
  });
});
describe('App shell — logout (Task 013)', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [App],
      providers: [
        // The logout navigates to /login: the stub keeps it resolvable.
        provideRouter([
          { path: 'transactions', component: TransactionsStub },
          { path: 'login', component: TransactionsStub },
        ]),
        provideAnimations(),
        provideHttpClient(),
      ],
    });
  });

  it('hides the logout entry without a session', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(TestBed.inject(AuthService).authenticated()).toBe(false);
    // The menu content is lazy: the item is not in the DOM at all.
    expect(root.querySelector('[data-testid="menu-logout"]')).toBeNull();
  });

  it('shows the logout entry with a live session and drops it', async () => {
    localStorage.setItem(
      'xmoney.session',
      JSON.stringify({ token: 't', expiresAt: Math.floor(Date.now() / 1000) + 3600 }),
    );
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const auth = TestBed.inject(AuthService);
    expect(auth.authenticated()).toBe(true);
    // Open the settings menu, then click logout.
    (root.querySelector('[data-testid="settings-menu-trigger"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const item = document.querySelector(
      '[data-testid="menu-logout"]',
    ) as HTMLButtonElement | null;
    expect(item).toBeTruthy();
    item?.click();
    fixture.detectChanges();
    expect(auth.session()).toBeNull();
    expect(localStorage.getItem('xmoney.session')).toBe('null');
  });
});
