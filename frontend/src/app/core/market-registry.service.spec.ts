import { TestBed } from '@angular/core/testing';

import { MarketRegistryService } from './market-registry.service';
import { OwnedListing, OwnedSecurity } from './models';

function security(overrides: Partial<OwnedSecurity> & Pick<OwnedSecurity, 'id' | 'name'>): OwnedSecurity {
  return {
    source_id: null,
    symbol: null,
    currency_iso: 'EUR',
    country: null,
    watchlist: false,
    maturity_date: null,
    coupon_rate: null,
    ...overrides,
  };
}

function listing(overrides: Partial<OwnedListing> & Pick<OwnedListing, 'id' | 'security_id'>): OwnedListing {
  return {
    security_name: 'ENEL',
    symbol: null,
    provider: 'milano-finanza',
    provider_key: '2ae',
    provider_key2: '008b',
    mic: null,
    currency_iso: null,
    manual: false,
    updated_at: '2026-12-29T00:00:00Z',
    ...overrides,
  };
}

describe('MarketRegistryService', () => {
  let service: MarketRegistryService;

  beforeEach(() => {
    service = TestBed.inject(MarketRegistryService);
  });

  it('resolves the identity from the listing keys (cs + rt pair)', () => {
    const identity = service.resolve(security({ id: 1, name: 'ENEL' }), listing({ id: 10, security_id: 1 }));
    expect(identity).not.toBeNull();
    expect(identity?.isin).toBe('IT0003128367');
    expect(identity?.mic).toBe('MTA');
    expect(identity?.type).toBe('stock');
    expect(identity?.currencyIso).toBe('EUR');
  });

  it('falls back to the name when the listing carries no keys', () => {
    // Index entries carry no ISIN/MIC — the identity still resolves
    // (the nulls are the honest answer, never a guess).
    const identity = service.resolve(
      security({ id: 2, name: 'FTSE MIB' }),
      listing({ id: 11, security_id: 2, provider_key: '2ad', provider_key2: '0007' }),
    );
    expect(identity?.name).toBe('FTSE MIB');
    expect(identity?.isin).toBeNull();
    expect(identity?.mic).toBeNull();
    expect(identity?.type).toBe('index');
  });

  it('matches the name without a listing (normalised, case/punctuation-free)', () => {
    const identity = service.resolve(security({ id: 3, name: 'enel ' }), null);
    expect(identity?.isin).toBe('IT0003128367');
  });

  it('returns null for unknown securities and non-MF providers', () => {
    expect(service.resolve(security({ id: 4, name: 'Titolo Ignoto SA' }), null)).toBeNull();
    const foreign = service.resolve(
      security({ id: 5, name: 'ENEL' }),
      listing({ id: 12, security_id: 5, provider: 'twelve-data' }),
    );
    // The keys belong to another provider: the name fallback still
    // resolves (the registry names are provider-independent).
    expect(foreign?.isin).toBe('IT0003128367');
    expect(service.resolveForListing(listing({ id: 13, security_id: 5, provider: 'twelve-data' }))).toBeNull();
  });
});