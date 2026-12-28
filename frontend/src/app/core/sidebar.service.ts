import { Injectable, effect, inject, signal } from '@angular/core';

import { UI_STORAGE, UiStorage } from './ui-storage';

const COLLAPSED_STORAGE_KEY = 'xmoney.sidebar';

/**
 * Sidebar UI state: the desktop collapsed (icons-only) mode is persisted
 * through the [[UiStorage]] port (ADR-017); the mobile overlay state
 * lives only in memory (it must always start closed so a fresh page
 * load never covers the content).
 */
@Injectable({ providedIn: 'root' })
export class SidebarService {
  private readonly storage = inject(UI_STORAGE);

  /** Desktop: icons-only mode (the sidenav stays open, 72px wide). */
  readonly collapsed = signal<boolean>(readStoredCollapsed(this.storage));

  /** Mobile overlay: the sidenav slides over the content, then closes. */
  readonly mobileOpen = signal<boolean>(false);

  constructor() {
    effect(() => {
      this.storage.set(COLLAPSED_STORAGE_KEY, this.collapsed() ? '1' : '0');
    });
  }

  toggleCollapsed(): void {
    this.collapsed.update((value) => !value);
  }

  openMobile(): void {
    this.mobileOpen.set(true);
  }

  closeMobile(): void {
    this.mobileOpen.set(false);
  }

  toggleMobile(): void {
    this.mobileOpen.update((value) => !value);
  }
}

function readStoredCollapsed(storage: UiStorage): boolean {
  return storage.get(COLLAPSED_STORAGE_KEY) === '1';
}