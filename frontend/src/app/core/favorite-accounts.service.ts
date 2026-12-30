import { Injectable, inject } from '@angular/core';

import { UiPreferencesService } from './ui-preferences.service';

/** Runtime guard for the persisted value (a corrupt entry falls back). */
function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'number');
}

/**
 * Favorite accounts (issue #14): the persisted selection shared by the
 * Accounts page (mark/unmark) and the dashboard (rendering). The choice
 * survives restarts by stable account ID (ADR-017 family — the write-back
 * effect is anchored to the UiPreferencesService injector).
 *
 * Favorites control the dashboard's displayed list only, never the
 * overall financial totals; a removed account simply stops matching.
 */
@Injectable({ providedIn: 'root' })
export class FavoriteAccountsService {
  /** The favorite account IDs, in selection order. */
  readonly ids = inject(UiPreferencesService).persistedSignal<number[]>(
    'home.favoriteAccounts',
    [],
    { validate: isNumberArray },
  );

  isFavorite(id: number): boolean {
    return this.ids().includes(id);
  }

  toggle(id: number): void {
    const current = this.ids();
    this.ids.set(
      current.includes(id) ? current.filter((x) => x !== id) : [...current, id],
    );
  }
}