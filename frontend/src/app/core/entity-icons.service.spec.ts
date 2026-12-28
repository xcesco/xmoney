import { TestBed } from '@angular/core/testing';

import { EntityIconsService, FALLBACK_ICON_ID } from './entity-icons.service';

function service(): EntityIconsService {
  TestBed.configureTestingModule({});
  return TestBed.inject(EntityIconsService);
}

describe('EntityIconsService', () => {
  it('exposes the whole catalogue in registry order', () => {
    const icons = service().icons;
    expect(icons.length).toBe(136);
    expect(icons[0].id).toBe('account:bank-account');
    expect(icons[icons.length - 1].id).toBe('navigation:generic');
    // Every id is qualified (group:key) and unique.
    const ids = new Set(icons.map((icon) => icon.id));
    expect(ids.size).toBe(icons.length);
    for (const icon of icons) {
      expect(icon.id).toMatch(/^[a-z]+:[a-z0-9-]+$/);
    }
  });

  it('exposes the eight groups with their registry counts', () => {
    const groups = service().groups;
    expect(groups.map((group) => group.id)).toEqual([
      'account',
      'payment',
      'investment',
      'transaction',
      'category',
      'entity',
      'status',
      'navigation',
    ]);
    expect(groups.reduce((sum, group) => sum + group.count, 0)).toBe(136);
  });

  it('resolves an exact qualified id', () => {
    const icon = service().byId('payment:prepaid-card');
    expect(icon?.labelIt).toBe('Carta prepagata');
    expect(icon?.asset).toBe('icons/payment/prepaid-card.svg');
  });

  it('never fails resolution: unknown, empty and null ids answer the fallback', () => {
    const icons = service();
    for (const label of ['account:spaceship', '', '   ', null]) {
      const resolved = icons.resolve(label);
      expect(resolved.id).toBe(FALLBACK_ICON_ID);
      expect(resolved.asset).toBe('icons/navigation/generic.svg');
    }
    expect(icons.fallbackId).toBe('navigation:generic');
  });

  it('builds asset URLs under the public copy', () => {
    const icons = service();
    expect(icons.assetUrl('account:cash-account')).toBe(
      'entity-icons/icons/account/cash-account.svg',
    );
    expect(icons.assetUrl('whatever')).toBe('entity-icons/icons/navigation/generic.svg');
  });

  it('reports suggestions and labels, and nothing for unknown ids', () => {
    const icons = service();
    expect(icons.suggestedColor('transaction:transfer')).toBe('#60A5FA');
    expect(icons.label('transaction:transfer')).toBe('Trasferimento');
    expect(icons.suggestedColor('nope:nope')).toBeNull();
    expect(icons.label('nope:nope')).toBe('');
  });

  it('searches by id, label and alias, case-insensitively', () => {
    const icons = service();
    expect(icons.search('DIVIDENDO').map((icon) => icon.id)).toContain('transaction:dividend');
    expect(icons.search('prepagata').map((icon) => icon.id)).toContain('payment:prepaid-card');
    expect(icons.search('account:').length).toBe(13);
    expect(icons.search('zzz')).toHaveLength(0);
    // An empty search returns the whole catalogue.
    expect(icons.search('')).toHaveLength(136);
    expect(icons.search('   ')).toHaveLength(136);
  });
});