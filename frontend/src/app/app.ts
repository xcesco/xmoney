import { BreakpointObserver } from '@angular/cdk/layout';
import {
  ChangeDetectionStrategy,
  Component,
  HostListener,
  ViewChild,
  computed,
  effect,
  inject,
  isDevMode,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { MatIconButton } from '@angular/material/button';
import { MatDivider } from '@angular/material/divider';
import { MatMenu, MatMenuItem, MatMenuTrigger } from '@angular/material/menu';
import { MatSidenav, MatSidenavContainer, MatSidenavContent } from '@angular/material/sidenav';
import { MatTooltip } from '@angular/material/tooltip';
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';

import { XMoneyIconComponent } from './ui/xmoney-icon.component';

import { AuthService } from './core/auth.service';
import { TranslationKey } from './core/i18n';
import { CRUMB_LABEL_KEYS, MAIN_NAV_ITEMS, NavItem, TOOLS_NAV_ITEMS } from './core/nav-items';
import { CONTEXT_MENU_ENABLED } from './core/platform';
import { SettingsService } from './core/settings.service';
import { SidebarService } from './core/sidebar.service';
import { APP_VERSION } from './core/version';

/** Below this width the sidebar becomes an overlay (hamburger) drawer. */
const MOBILE_QUERY = '(max-width: 959.98px)';

/**
 * Application shell: collapsible sidebar (extended / icons-only / mobile
 * overlay), top bar with breadcrumbs, global-search provision, theme cycle
 * and settings menu; pages render through the lazy-loaded router outlet.
 */
@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterOutlet,
    RouterLink,
    MatSidenavContainer,
    MatSidenav,
    MatSidenavContent,
    MatIconButton,
    MatDivider,
    MatMenu,
    MatMenuItem,
    MatMenuTrigger,
    MatTooltip,
    XMoneyIconComponent,
  ],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {
  protected readonly settings = inject(SettingsService);
  protected readonly sidebar = inject(SidebarService);
  protected readonly auth = inject(AuthService);
  protected readonly version = APP_VERSION;
  private readonly contextMenuEnabled = inject(CONTEXT_MENU_ENABLED);

  protected readonly mainItems: readonly NavItem[] = MAIN_NAV_ITEMS;
  protected readonly toolItems: readonly NavItem[] = TOOLS_NAV_ITEMS.filter(
    (item) => !item.devOnly || isDevMode(),
  );

  private readonly router = inject(Router);
  private readonly breakpoints = inject(BreakpointObserver);

  /** Desktop-first: below 960px the sidebar becomes an overlay drawer. */
  protected readonly isMobile = toSignal(
    this.breakpoints.observe(MOBILE_QUERY).pipe(map((result) => result.matches)),
    { initialValue: false },
  );

  protected readonly sidenavMode = computed<'side' | 'over'>(() =>
    this.isMobile() ? 'over' : 'side',
  );

  /**
   * Desktop: the drawer is always open — "collapsed" means the icons-only
   * rail (width + label hiding via `.is-collapsed`), not a closed drawer.
   * Mobile: it is an overlay drawer driven by `mobileOpen`.
   */
  protected readonly sidenavOpened = computed(() =>
    this.isMobile() ? this.sidebar.mobileOpen() : true,
  );

  /** Icons-only styling applies on desktop only (mobile is always extended). */
  protected readonly collapsedStyle = computed(
    () => this.sidebar.collapsed() && !this.isMobile(),
  );

  /** Current section label for the breadcrumb trail (null on the dashboard). */
  protected readonly crumb = signal<TranslationKey | null>(null);

  /**
   * First URL path segment — drives the sidebar highlight. Signal-based on
   * purpose: `routerLinkActive` goes stale under zoneless change detection
   * after a programmatic `router.navigate` (the accounts → transactions
   * deep link), while signal writes always re-render.
   */
  protected readonly activeSegment = signal('');

  /** The login page carries no chrome (Task 013): bare shell mode. */
  protected readonly isLogin = computed(() => this.activeSegment() === 'login');

  protected readonly themeIcon = computed(() => {
    switch (this.settings.themeMode()) {
      case 'light':
        return 'light_mode';
      case 'dark':
        return 'dark_mode';
      case 'system':
        return 'brightness_auto';
    }
  });

  protected readonly themeLabel = computed(() => {
    switch (this.settings.themeMode()) {
      case 'light':
        return this.settings.t('settings.themeLight');
      case 'dark':
        return this.settings.t('settings.themeDark');
      case 'system':
        return this.settings.t('settings.themeSystem');
    }
  });

  @ViewChild('container') private readonly container?: MatSidenavContainer;

  constructor() {
    this.updateCrumb(this.router.url);
    this.router.events
      .pipe(filter((event) => event instanceof NavigationEnd), takeUntilDestroyed())
      .subscribe(() => {
        this.updateCrumb(this.router.url);
        this.sidebar.closeMobile();
      });

    // MatDrawerContainer recomputes the content margins only on drawer
    // toggle/mode changes; the sidebar width is driven by CSS, so nudge the
    // container after every width-affecting change (once the DOM has the
    // new width, hence the microtask).
    effect(() => {
      this.collapsedStyle();
      this.sidenavOpened();
      queueMicrotask(() => this.container?.updateContentMargins());
    });
  }

  protected cycleTheme(): void {
    this.settings.cycleThemeMode();
  }

  /**
   * Issue #39 (D14): on the installed desktop app the generic WebView2
   * right-click menu gives way to contextual actions. Rows handle their
   * own `contextmenu` (the anchor stops propagation before this
   * document-level rule sees it); this suppresses the generic menu over
   * page chrome while the native one stays over editable fields, text
   * selections and links (clipboard, spelling, open-in-new-tab). The web
   * bundle keeps the browser menu everywhere: the token defaults to
   * `IS_DESKTOP` and the listener stays inert.
   */
  @HostListener('document:contextmenu', ['$event'])
  protected onDocumentContextMenu(event: MouseEvent): void {
    if (!this.contextMenuEnabled || event.defaultPrevented) return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (
      target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable
    ) {
      return; // native editing menu (cut/copy/paste, spelling)
    }
    if (window.getSelection()?.toString()) return; // native menu over a selection
    if (target.closest('a')) return; // links keep navigate / copy-link
    event.preventDefault();
  }

  private updateCrumb(url: string): void {
    const segment = url.split(/[?#]/)[0].split('/').filter(Boolean)[0] ?? '';
    this.crumb.set(CRUMB_LABEL_KEYS[segment] ?? null);
    this.activeSegment.set(segment);
  }
}