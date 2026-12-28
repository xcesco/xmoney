import { TestBed } from '@angular/core/testing';

import {
  FinancialInstitutionsService,
  normalizeInstitutionLabel,
} from './financial-institutions.service';

describe('FinancialInstitutionsService', () => {
  let service: FinancialInstitutionsService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(FinancialInstitutionsService);
  });

  it('exposes the whole catalogue', () => {
    expect(service.institutions.length).toBeGreaterThanOrEqual(23);
    expect(service.institutions.map((i) => i.id)).toContain('poste-italiane');
    // ABI policy: unverified by design.
    expect(service.institutions.every((i) => i.abi === null)).toBe(true);
  });

  describe('normalizeInstitutionLabel', () => {
    it('lowercases, strips accents, collapses spaces and legal forms', () => {
      expect(normalizeInstitutionLabel('BANCA  GENERALI')).toBe('banca generali');
      expect(normalizeInstitutionLabel('Crédit Agricole S.p.A.')).toBe('credit agricole');
      expect(normalizeInstitutionLabel(' Intesa Sanpaolo S.p.A. ')).toBe('intesa sanpaolo');
    });
  });

  describe('byId', () => {
    it('finds an institution by id (case-insensitive)', () => {
      expect(service.byId('poste-italiane')?.name).toBe('Poste Italiane');
      expect(service.byId('UNICREDIT')?.name).toBe('UniCredit');
      expect(service.byId('niente')).toBeNull();
    });
  });

  describe('lookup', () => {
    it('matches names and aliases exactly (normalised)', () => {
      expect(service.lookup('Banca Generali')?.id).toBe('banca-generali');
      expect(service.lookup('BANCA GENERALI')?.id).toBe('banca-generali');
      expect(service.lookup('Banco Posta')?.id).toBe('bancoposta');
      expect(service.lookup('Posta Clik')?.id).toBe('poste-italiane');
      expect(service.lookup('MPS')?.id).toBe('mps');
    });

    it('matches compound real-world labels unambiguously', () => {
      // The real data carries year suffixes and double spaces.
      expect(service.lookup('BANCA  GENERALI 20')?.id).toBe('banca-generali');
      expect(service.lookup('BANCO POSTA 11')?.id).toBe('bancoposta');
      expect(service.lookup('POSTE 2002')?.id).toBe('poste-italiane');
    });

    it('returns null for unknown, generic or ambiguous labels', () => {
      expect(service.lookup('IW BANK')).toBeNull();
      expect(service.lookup('conto cassa contanti')).toBeNull();
      // "Banca" alone matches every candidate → ambiguous → null.
      expect(service.lookup('Banca')).toBeNull();
      expect(service.lookup(null)).toBeNull();
      expect(service.lookup('   ')).toBeNull();
    });
  });

  describe('iconUrl', () => {
    it('resolves registry paths under banks/ per mode', () => {
      const inst = service.byId('unicredit');
      expect(service.iconUrl(inst, 'original')).toBe('banks/original/unicredit.svg');
      expect(service.iconUrl(inst, 'monochrome')).toBe('banks/monochrome/unicredit.svg');
      expect(service.iconUrl(inst, 'compact')).toBe('banks/compact/unicredit.svg');
    });

    it('degrades unknown institutions to the generic pictogram', () => {
      expect(service.iconUrl(null, 'original')).toBe('banks/compact/generic-bank.svg');
      expect(service.iconUrl(null, 'monochrome')).toBe('banks/compact/generic-bank.svg');
      expect(service.iconUrl(null, 'compact')).toBe('banks/compact/generic-bank.svg');
      expect(service.fallbackPath).toBe('compact/generic-bank.svg');
    });
  });

  describe('suggestedColor', () => {
    it('returns the catalogue suggestion, or null', () => {
      expect(service.suggestedColor(service.byId('unicredit'))).toBe('#E2001A');
      expect(service.suggestedColor(null)).toBeNull();
    });
  });
});