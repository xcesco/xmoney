import { en, it as itDict, LANGUAGES, translate } from './i18n';

describe('i18n dictionaries', () => {
  it('have identical key sets in Italian and English', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(itDict).sort());
  });

  it('have no empty values', () => {
    for (const [key, value] of Object.entries(itDict)) {
      expect(value, `it.${key}`).toBeTruthy();
    }
    for (const [key, value] of Object.entries(en)) {
      expect(value, `en.${key}`).toBeTruthy();
    }
  });

  it('declares exactly it and en', () => {
    expect(LANGUAGES.map((l) => l.code)).toEqual(['it', 'en']);
  });
});

describe('translate()', () => {
  it('translates into the requested language', () => {
    expect(translate('it', 'nav.dashboard')).toBe('Dashboard');
    expect(translate('en', 'nav.dashboard')).toBe('Dashboard');
    expect(translate('it', 'nav.accounts')).toBe('Conti');
    expect(translate('en', 'shell.collapseSidebar')).toBe('Collapse the sidebar');
  });
});