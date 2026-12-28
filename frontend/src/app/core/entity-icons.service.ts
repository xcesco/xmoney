import { Injectable } from '@angular/core';

import entityRegistry from './entity-registry.json';

/** The eight semantic groups of the entity-icon catalogue (Task 016). */
export type IconGroup =
  | 'account'
  | 'payment'
  | 'investment'
  | 'transaction'
  | 'category'
  | 'entity'
  | 'status'
  | 'navigation';

/** How an entity icon is coloured. */
export type IconColorMode = 'theme' | 'semantic' | 'custom';

/** The standard icon sizes (px) — one per design token (`--xmoney-icon-*`). */
export type IconSize = 16 | 20 | 24 | 32 | 48;

/** One catalogue entry of `entity-registry.json`. */
export interface EntityIcon {
  /** Qualified id, e.g. `account:bank-account` (group-scoped, collision-free). */
  readonly id: string;
  readonly group: IconGroup;
  readonly key: string;
  readonly labelIt: string;
  readonly aliases: readonly string[];
  /** Design-system suggestion, never a brand certification. */
  readonly suggestedColor: string;
  /** Registry-relative asset path under `entity-icons/`. */
  readonly asset: string;
}

/** One catalogue group with its display label (registry order). */
export interface EntityIconGroup {
  readonly id: IconGroup;
  readonly labelIt: string;
  readonly count: number;
}

/** Assets live in `frontend/public/entity-icons/` (copied from the package). */
const ASSET_BASE = 'entity-icons';

/** The registry's fallback: every unknown label degrades to it. */
export const FALLBACK_ICON_ID = 'navigation:generic';

/** Lowercase, whitespace-collapsed form used by the search. */
function normalize(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Centralised entity-icon catalogue (Task 016): the frontend copy of
 * `docs/reference/xmoney-entity-icons/registry.json` (136 icons, 8
 * groups). Resolution never fails — an unknown, empty or null id
 * degrades to `navigation:generic`; components never see file paths,
 * only qualified ids.
 */
@Injectable({ providedIn: 'root' })
export class EntityIconsService {
  /** Every catalogue entry, in registry order. */
  readonly icons: readonly EntityIcon[] = (
    entityRegistry.icons as unknown as readonly EntityIcon[]
  ).slice();

  /** The group metadata (id, label, count) for filters and galleries. */
  readonly groups: readonly EntityIconGroup[] = (
    entityRegistry.groups as unknown as readonly EntityIconGroup[]
  ).slice();

  /** The fallback id — also the answer of `resolve()` to anything unknown. */
  readonly fallbackId = FALLBACK_ICON_ID;

  /** Exact qualified-id lookup (`account:bank-account`). */
  byId(id: string | null): EntityIcon | null {
    if (id === null) return null;
    return this.icons.find((icon) => icon.id === id) ?? null;
  }

  /**
   * Resolve any label to a catalogue entry — **never null**: unknown,
   * empty and null ids all answer with the fallback entry, so a caller
   * can render unconditionally.
   */
  resolve(id: string | null): EntityIcon {
    return this.byId(id) ?? this.icons.find((icon) => icon.id === FALLBACK_ICON_ID) ?? this.icons[0];
  }

  /** Asset URL for one icon id (fallback included). */
  assetUrl(id: string | null): string {
    return `${ASSET_BASE}/${this.resolve(id).asset}`;
  }

  /** The catalogue's aesthetic suggestion (never a brand certification). */
  suggestedColor(id: string | null): string | null {
    return this.byId(id)?.suggestedColor ?? null;
  }

  /** The catalogue's Italian label (the registry is it-IT only). */
  label(id: string | null): string {
    return this.byId(id)?.labelIt ?? '';
  }

  /**
   * Gallery search: case/space-insensitive containment on the qualified
   * id, the group key, the Italian label and the (group-scoped)
   * aliases. Aliases may be ambiguous across groups — the gallery shows
   * every match and the id disambiguates.
   */
  search(term: string): readonly EntityIcon[] {
    const needle = normalize(term);
    if (!needle) return this.icons;
    return this.icons.filter((icon) =>
      [icon.id, icon.key, icon.labelIt, ...icon.aliases].some((field) =>
        normalize(field).includes(needle),
      ),
    );
  }
}