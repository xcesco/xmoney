import { Injectable } from '@angular/core';

import bankRegistry from './bank-registry.json';

/** How a financial institution logo is rendered. */
export type InstitutionIconMode = 'original' | 'monochrome' | 'compact';

/**
 * One catalogue entry of `bank-registry.json` (Task 015). The registry
 * is the single source of truth: components never duplicate institution
 * data, they resolve labels through this service.
 */
export interface FinancialInstitution {
  readonly id: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly kind: string;
  /** Unverified by design (`null`): never deduced from IBAN or aliases. */
  readonly abi: string | null;
  readonly suggestedColor: string;
  /** Registry-relative asset paths under `banks/`. */
  readonly original: string;
  readonly monochrome: string;
  readonly compact: string;
  readonly compactIsOfficial: boolean;
  readonly symbol?: string;
  readonly symbolMonochrome?: string;
  readonly rightsNote?: string;
  readonly notes?: string;
}

/** Assets live in `frontend/public/banks/` (copied from the reference package). */
const ASSET_BASE = 'banks';

/** Generic bank pictogram for unknown institutions and cash accounts. */
const FALLBACK_PATH = 'compact/generic-bank.svg';

/** Legal-form tokens that carry no identity ("S.p.A.", "S.C.p.A.", …). */
const NOISE_TOKENS: ReadonlySet<string> = new Set(['spa', 'scpa', 'sca', 'simp']);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Lowercase, accent-free, whitespace-collapsed, legal-form-free form of
 * a label — the matching key for names and aliases.
 */
export function normalizeInstitutionLabel(value: string): string {
  const tokens = value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // combining diacritics
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((token) => token.length > 0);

  // Drop legal-form noise: "S.p.A." tokenises to "s p a" (also the
  // whole-word forms kept in NOISE_TOKENS).
  const kept: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const isLegalForm =
      (token === 's' || token === 'sc' || token === 'sca') &&
      tokens[index + 1] === 'p' &&
      tokens[index + 2] === 'a';
    if (isLegalForm) {
      index += 2;
      continue;
    }
    if (NOISE_TOKENS.has(token)) continue;
    kept.push(token);
  }
  return kept.join(' ');
}

function containsWholeWord(haystack: string, needle: string): boolean {
  return new RegExp(`\\b${escapeRegExp(needle)}\\b`).test(haystack);
}

/**
 * Centralised financial-institution catalogue (Task 015): search by id,
 * name or alias, resolve asset URLs and suggested colours, and degrade
 * unknown labels to the generic pictogram. The catalogue is the frontend
 * copy of `docs/reference/xmoney-bank-icons/registry.json` — extend it
 * there (aliases, new institutions) and re-copy; nothing else changes.
 */
@Injectable({ providedIn: 'root' })
export class FinancialInstitutionsService {
  /** Every catalogue entry, in registry order. */
  readonly institutions: readonly FinancialInstitution[] = (
    bankRegistry.institutions as readonly FinancialInstitution[]
  ).slice();

  /** Path of the generic pictogram (unknown banks, cash, generic accounts). */
  readonly fallbackPath = FALLBACK_PATH;

  /** Exact id lookup. */
  byId(id: string): FinancialInstitution | null {
    const needle = normalizeInstitutionLabel(id);
    if (!needle) return null;
    return this.institutions.find((institution) => normalizeInstitutionLabel(institution.id) === needle) ?? null;
  }

  /**
   * Resolve a raw label (an account's `institution` field, an id, a
   * name or an alias) to a catalogue entry:
   *
   * 1. normalised equality on id, name or alias;
   * 2. otherwise **unambiguous** whole-word containment in either
   *    direction ("BANCA GENERALI 20" → Banca Generali), so historic or
   *    compound labels still match without ever guessing between two
   *    candidates.
   *
   * `null` means "use the fallback" — never an error.
   */
  lookup(label: string | null): FinancialInstitution | null {
    if (label === null) return null;
    const needle = normalizeInstitutionLabel(label);
    if (!needle) return null;

    const byId = this.byId(label);
    if (byId) return byId;

    for (const institution of this.institutions) {
      for (const candidate of [institution.name, ...institution.aliases]) {
        if (normalizeInstitutionLabel(candidate) === needle) return institution;
      }
    }

    const matches = new Set<FinancialInstitution>();
    for (const institution of this.institutions) {
      for (const candidate of [institution.name, ...institution.aliases]) {
        const norm = normalizeInstitutionLabel(candidate);
        if (!norm) continue;
        if (containsWholeWord(needle, norm) || containsWholeWord(norm, needle)) {
          matches.add(institution);
        }
      }
    }
    return matches.size === 1 ? matches.values().next().value ?? null : null;
  }

  /**
   * Asset URL for one institution in one mode. Unknown institutions
   * (or a null entry) always resolve to the generic pictogram — the
   * mode is irrelevant for the fallback.
   */
  iconUrl(institution: FinancialInstitution | null, mode: InstitutionIconMode): string {
    if (institution === null) return `${ASSET_BASE}/${FALLBACK_PATH}`;
    const path =
      mode === 'original'
        ? institution.original
        : mode === 'monochrome'
          ? institution.monochrome
          : institution.compact;
    return `${ASSET_BASE}/${path}`;
  }

  /** The catalogue's aesthetic suggestion (never a brand certification). */
  suggestedColor(institution: FinancialInstitution | null): string | null {
    return institution?.suggestedColor ?? null;
  }
}