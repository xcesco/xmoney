import { Injectable } from '@angular/core';

import { normalizeInstitutionLabel } from './financial-institutions.service';
import { OwnedListing, OwnedSecurity } from './models';

import marketListings from './market-listings.json';

/**
 * The instrument-type vocabulary of the portfolio dashboard's filter:
 * the registry distinguishes stocks from indices, the holdings report
 * flags bond fields (`nonlinear`), anything else is "other".
 */
export type InstrumentType = 'stock' | 'index' | 'bond' | 'other';

/**
 * What the registry resolves for one security: the identity the
 * dashboard's expanded view shows (ISIN, exchange, type) and the
 * market/currency filters consume. `null` everywhere the registry has
 * no entry — never a guess.
 */
export interface MarketInstrumentIdentity {
  readonly name: string;
  readonly isin: string | null;
  readonly mic: string | null;
  readonly kind: string;
  readonly type: Exclude<InstrumentType, 'bond'>;
  readonly currencyIso: string | null;
}

/** One raw row of `market-listings.json` (the registry's own shape). */
interface RegistryRow {
  readonly name: string;
  readonly isin: string | null;
  readonly symbol: string | null;
  readonly mic: string | null;
  readonly currency_iso: string | null;
  readonly kind: string;
  readonly source: string;
  /** MF `codiceStrumento` (3 chars). */
  readonly cs: string;
  /** MF `stockCodeRT` (4 chars). */
  readonly rt: string;
}

const ROWS: readonly RegistryRow[] = (marketListings as { listings: RegistryRow[] }).listings;

/** The provider whose keys the registry encodes. */
const MF_PROVIDER = 'milano-finanza';

/**
 * Resolves a security's market identity (ISIN / MIC / type) offline,
 * over the bundled registry copy — the same two-copies pattern as the
 * bank and entity catalogues (provenance copy under
 * `docs/reference/xmoney-market-data/`, live copy here; extend the
 * package, re-copy). The provider search itself stays a backend port
 * method: the browser/webview never calls the provider directly.
 *
 * Resolution order: the security's listing keys (exact
 * `(provider_key, provider_key2)` = `(cs, rt)` pair, then the
 * `cs`-only best effort) → the normalised registry name.
 */
@Injectable({ providedIn: 'root' })
export class MarketRegistryService {
  private readonly byPair = new Map<string, RegistryRow>();
  private readonly byCode = new Map<string, RegistryRow>();
  private readonly byName = new Map<string, RegistryRow>();

  constructor() {
    for (const row of ROWS) {
      this.byPair.set(`${row.cs} ${row.rt}`, row);
      if (!this.byCode.has(row.cs)) this.byCode.set(row.cs, row);
      const key = normalizeInstitutionLabel(row.name);
      if (!this.byName.has(key)) this.byName.set(key, row);
    }
  }

  /** The registry row a listing points at, or `null`. */
  resolveForListing(listing: OwnedListing | null | undefined): RegistryRow | null {
    if (listing === null || listing === undefined) return null;
    if (listing.provider !== MF_PROVIDER) return null;
    const exact = this.byPair.get(`${listing.provider_key} ${listing.provider_key2 ?? ''}`);
    return exact ?? this.byCode.get(listing.provider_key) ?? null;
  }

  /** The identity to show for a security: listing keys first, the
   * normalised name as the fallback, `null` when the registry has
   * neither. */
  resolve(
    security: OwnedSecurity,
    listing: OwnedListing | null | undefined,
  ): MarketInstrumentIdentity | null {
    const row =
      this.resolveForListing(listing) ??
      this.byName.get(normalizeInstitutionLabel(security.name)) ??
      null;
    if (row === null) return null;
    return {
      name: row.name,
      isin: row.isin,
      mic: row.mic,
      kind: row.kind,
      type: row.kind === 'stock' ? 'stock' : row.kind === 'index' ? 'index' : 'other',
      currencyIso: row.currency_iso,
    };
  }
}