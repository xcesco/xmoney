import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideRouter, Router } from '@angular/router';

import { TranslationKey } from '../../core/i18n';
import { AccountKind, OwnedAccount, OwnedCurrency } from '../../core/models';
import { CONTEXT_MENU_ENABLED } from '../../core/platform';
import { SettingsService } from '../../core/settings.service';
import { AccountDialogComponent, AccountDialogData } from './account-dialog.component';
import {
  ACCOUNT_KIND_ORDER,
  AccountsComponent,
  groupAccounts,
} from './accounts.component';

// --- Fixtures ---------------------------------------------------------------

function account(overrides: Partial<OwnedAccount> & Pick<OwnedAccount, 'id' | 'name'>): OwnedAccount {
  return {
    source_id: overrides.id,
    currency_id: 43,
    currency_iso: 'EUR',
    currency_owned_id: 2,
    account_kind: 'bank',
    institution: null,
    customer_ref: null,
    credit_limit: null,
    opening_balance: null,
    icon_id: null,
    icon_color: null,
    closed: false,
    closed_on: null,
    balance: 0,
    transactions: 0,
    ...overrides,
  };
}

const EURO_CURRENCY: OwnedCurrency = {
  id: 2,
  source_id: 43,
  name: 'Euro',
  iso_code: 'EUR',
  symbol: '€',
  account_count: 3,
};

function identity(key: TranslationKey): string {
  return key;
}

// --- Pure grouping ------------------------------------------------------------

describe('groupAccounts', () => {
  it('groups by kind in canonical order and skips empty kinds', () => {
    const accounts = [
      account({ id: 1, name: 'Invest', account_kind: 'investment' }),
      account({ id: 2, name: 'Bank', account_kind: 'bank' }),
    ];
    const groups = groupAccounts(accounts, identity);
    expect(groups.map((g) => g.kind)).toEqual(['bank', 'investment']);
    expect(groups[0].count).toBe(1);
    expect(groups[0].label).toBe('accounts.kind.bank');
  });

  it('computes one subtotal per currency slice', () => {
    const accounts = [
      account({ id: 1, name: 'A', balance: 100.25 }),
      account({ id: 2, name: 'B', balance: -0.25 }),
      account({ id: 3, name: 'C', currency_iso: 'USD', currency_id: 32, balance: 10 }),
    ];
    const groups = groupAccounts(accounts, identity);
    expect(groups.length).toBe(1);
    const slices = groups[0].currencyGroups;
    // Slices sort by ISO code; EUR < USD.
    expect(slices.map((s) => s.iso)).toEqual(['EUR', 'USD']);
    expect(slices[0].subtotal).toBeCloseTo(100);
    expect(slices[1].subtotal).toBeCloseTo(10);
  });

  it('puts the no-currency slice last and keeps a zero balance slice', () => {
    const accounts = [
      account({ id: 1, name: 'NoCur', currency_iso: null, currency_id: null, balance: 0 }),
      account({ id: 2, name: 'Cur', currency_iso: 'EUR', balance: 5 }),
    ];
    const groups = groupAccounts(accounts, identity);
    expect(groups[0].currencyGroups.map((s) => s.iso)).toEqual(['EUR', null]);
    expect(groups[0].currencyGroups[1].subtotal).toBe(0);
  });
});

// --- Accounts page -------------------------------------------------------------

describe('AccountsComponent', () => {
  let http: HttpTestingController;

  const ACCOUNTS: OwnedAccount[] = [
    account({ id: 3, name: 'Conto corrente', institution: 'Banca di Test', balance: 1439.75, transactions: 4 }),
    account({ id: 2, name: 'Conto investimento', account_kind: 'investment', balance: -120 }),
    account({ id: 1, name: 'Conto chiuso', closed: true, closed_on: '2026-12-20', balance: 10 }),
    account({ id: 4, name: 'Conto creato', source_id: null, account_kind: 'other' }),
  ];

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [AccountsComponent, HttpClientTestingModule],
      providers: [provideZonelessChangeDetection(), provideRouter([])],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  function flushAll(): void {
    http.expectOne('/api/v1/owned/currencies').flush([EURO_CURRENCY]);
    http.expectOne('/api/v1/owned/accounts').flush(ACCOUNTS);
  }

  function render(): HTMLElement {
    const fixture = TestBed.createComponent(AccountsComponent);
    flushAll();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('renders one group per kind with currency subtotals and rows', () => {
    const root = render();
    // Kinds present: bank (2, one closed), investment, other → 3 groups.
    const groups = root.querySelectorAll('[data-testid="account-group"]');
    expect(groups.length).toBe(3);
    expect(groups[0].getAttribute('data-kind')).toBe('bank');

    const rows = root.querySelectorAll('[data-testid="account-row"]');
    expect(rows.length).toBe(4);

    // One subtotal per kind/currency slice: 1 + 1 + 1.
    const subtotals = root.querySelectorAll('[data-testid="currency-subtotal"]');
    expect(subtotals.length).toBe(3);
    expect(root.textContent).toContain('Conto creato');
    expect(root.textContent).toContain('Banca di Test');

    // The subtotal comes FIRST, then the column-header row (user
    // decision 2026-12-26): the header row lives inside each currency
    // block, below the subtotal.
    const block = root.querySelector('tbody');
    expect(block?.firstElementChild?.classList.contains('subtotal-row')).toBe(true);
    expect(block?.querySelector('tr.head-row')).toBeTruthy();
  });

  it('renders 24 px row icons: bank logo, kind default and legacy entity id', () => {
    // A bank-logo row (the picker's vocabulary), a default row and a
    // legacy entity-catalogue row (stored before the bank follow-up).
    // All three carry an institution so the small logo chip's rule
    // (follows the row icon) is observable.
    const accounts = [
      account({ id: 1, name: 'Conto corrente', institution: 'Banca di Test' }),
      account({
        id: 2,
        name: 'Conto Fineco',
        institution: 'Banca di Test',
        icon_id: 'fineco',
        icon_color: '#123456',
      }),
      account({
        id: 3,
        name: 'Carta',
        source_id: null,
        institution: 'Banca di Test',
        icon_id: 'payment:prepaid-card',
      }),
    ];
    const fixture = TestBed.createComponent(AccountsComponent);
    http.expectOne('/api/v1/owned/currencies').flush([EURO_CURRENCY]);
    http.expectOne('/api/v1/owned/accounts').flush(accounts);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const rows = root.querySelectorAll('.account-row');

    // Default row: kind pictogram, semantic mode → catalogue colour.
    const defaultMask = rows[0].querySelector(
      '.xm-icon[data-size="24"] .xm-icon__mask',
    ) as HTMLElement;
    expect(defaultMask.style.backgroundColor).toBe('#2DD4BF');
    // Bank row: the logo mask tinted with the stored colour.
    const bankMask = rows[1].querySelector(
      '.inst-chip .inst-mask',
    ) as HTMLElement;
    expect(bankMask.style.backgroundColor).toBe('#123456');
    // Legacy entity row: still an xm-icon, semantic colour.
    expect(root.querySelectorAll('.account-row .xm-icon[data-size="24"]').length).toBe(
      2,
    );
    // The kind-group header pictogram is 24 px too (user decision
    // 2026-12-26: «un po' più piccole, tipo 24»).
    expect(
      root.querySelector('.kind-group__header .xm-icon[data-size="24"]'),
    ).toBeTruthy();
    // The white chip (user decision 2026-12-26: «sfondo bianco ai
    // glifi»): row pictogram and kind header carry the chip class; the
    // bank path chips through `.inst-chip` (white in both themes).
    expect(rows[0].querySelector('xm-icon.xm-icon--chip')).toBeTruthy();
    expect(
      root.querySelector('.kind-group__header xm-icon.xm-icon--chip'),
    ).toBeTruthy();
    expect(rows[1].querySelector('.inst-chip')).toBeTruthy();
    // The 14 px institution logo chip follows the row icon: present on
    // the default row, dropped once a custom icon is stored (the name
    // text stays).
    expect(
      rows[0].querySelector('.account-name__institution xm-institution-icon'),
    ).toBeTruthy();
    expect(
      rows[1].querySelector('.account-name__institution xm-institution-icon'),
    ).toBeNull();
    expect(rows[1].querySelector('.account-name__institution')?.textContent).toContain(
      'Banca di Test',
    );
  });

  it('marks Money-imported accounts with the provenance badge', () => {
    const root = render();
    const imported = Array.from(root.querySelectorAll('[data-testid="account-row"]')).find((row) =>
      row.textContent?.includes('Conto corrente'),
    );
    expect(imported?.querySelector('[data-testid="xm-badge"]')?.textContent).toContain(
      'Importato da Money',
    );
    const created = Array.from(root.querySelectorAll('[data-testid="account-row"]')).find((row) =>
      row.textContent?.includes('Conto creato'),
    );
    // The badge is reserved for imports: an XMoney-created row carries
    // no provenance badge — the status badge is the only one left.
    expect(created?.querySelector('[data-testid="xm-badge"]')?.textContent).toContain('Aperto');
  });

  it('filters rows by the search box on name or institution', () => {
    const fixture = TestBed.createComponent(AccountsComponent);
    flushAll();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    const input = root.querySelector<HTMLInputElement>('[data-testid="accounts-search"]');
    input!.value = 'banca';
    input!.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const rows = root.querySelectorAll('[data-testid="account-row"]');
    expect(rows.length).toBe(1);
    expect(rows[0].textContent).toContain('Conto corrente');
  });

  it('navigates to the register pre-filtered on the account', () => {
    const fixture = TestBed.createComponent(AccountsComponent);
    flushAll();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    const router = TestBed.inject(Router);
    const spy = vi.spyOn(router, 'navigate').mockResolvedValue(true);

    const row = Array.from(root.querySelectorAll('[data-testid="account-row"]')).find((candidate) =>
      candidate.textContent?.includes('Conto corrente'),
    );
    row
      ?.querySelector<HTMLButtonElement>('[data-testid="account-transactions"]')
      ?.click();

    expect(spy).toHaveBeenCalledWith(['/transactions'], { queryParams: { account: 3 } });
  });

  it('hides closed accounts when the checkbox is set', () => {
    const fixture = TestBed.createComponent(AccountsComponent);
    flushAll();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    expect(root.querySelectorAll('[data-testid="account-row"]').length).toBe(4);

    const checkbox = root.querySelector<HTMLInputElement>('[data-testid="hide-closed"] input');
    checkbox!.click();
    fixture.detectChanges();

    const rows = root.querySelectorAll('[data-testid="account-row"]');
    expect(rows.length).toBe(3);
    expect(Array.from(rows).every((row) => !row.textContent?.includes('Conto chiuso'))).toBe(true);
  });

  it('confirms before closing: cancel sends nothing, accept closes and reloads', async () => {
    const fixture = TestBed.createComponent(AccountsComponent);
    flushAll();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    const row = Array.from(root.querySelectorAll('[data-testid="account-row"]')).find((candidate) =>
      candidate.textContent?.includes('Conto corrente'),
    )!;
    row.querySelector<HTMLButtonElement>('[data-testid="account-close"]')!.click();
    fixture.detectChanges();

    // The generic confirmation dialog opens, with the account's name.
    const dialog = document.querySelector('[data-testid="confirm-dialog"]');
    expect(dialog).toBeTruthy();
    expect(dialog!.textContent).toContain('Conto corrente');
    expect(dialog!.textContent).toContain('Chiudere il conto?');

    // Cancel: the dialog goes away (the overlay exit is animated, so
    // wait it out) and no HTTP call was made — the afterEach
    // `http.verify()` would fail on an unexpected request.
    (dialog!.querySelector('[data-testid="confirm-cancel"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeNull();
    });

    // Accept: close request, then the page reloads (two fresh GETs).
    row.querySelector<HTMLButtonElement>('[data-testid="account-close"]')!.click();
    fixture.detectChanges();
    const second = document.querySelector('[data-testid="confirm-dialog"]')!;
    (second.querySelector('[data-testid="confirm-accept"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      http
        .expectOne((request) => request.url === '/api/v1/owned/accounts/3/close')
        .flush(account({ id: 3, name: 'Conto corrente', closed: true }));
    });
    flushAll();
    fixture.detectChanges();
  });

  it('persists the hide-closed preference across page re-creations (ADR-017)', () => {
    const first = TestBed.createComponent(AccountsComponent);
    flushAll();
    first.detectChanges();
    const checkbox = (first.nativeElement as HTMLElement)
      .querySelector<HTMLInputElement>('[data-testid="hide-closed"] input')!;
    checkbox.click();
    first.detectChanges();
    expect(localStorage.getItem('accounts.hideClosed')).toBe('true');

    // A re-created page (reload) must come back with the filter applied.
    const second = TestBed.createComponent(AccountsComponent);
    flushAll();
    second.detectChanges();
    const root = second.nativeElement as HTMLElement;
    expect(root.querySelectorAll('[data-testid="account-row"]').length).toBe(3);
    expect(root.querySelector<HTMLInputElement>('[data-testid="hide-closed"] input')!.checked).toBe(
      true,
    );
  });

  it('marks and unmarks a favorite from the row star (issue #14)', () => {
    const fixture = TestBed.createComponent(AccountsComponent);
    flushAll();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    // The first bank row is «Conto corrente» (id 3): its star adds the
    // id to the persisted selection and fills in.
    const star = root.querySelector<HTMLButtonElement>(
      '[data-testid="account-favorite"]',
    )!;
    star.click();
    fixture.detectChanges();
    expect(localStorage.getItem('home.favoriteAccounts')).toBe('[3]');
    expect(star.classList.contains('is-favorite')).toBe(true);
    expect(star.getAttribute('aria-pressed')).toBe('true');

    // A second click unmarks: the star empties and the selection is [].
    star.click();
    fixture.detectChanges();
    expect(localStorage.getItem('home.favoriteAccounts')).toBe('[]');
    expect(star.classList.contains('is-favorite')).toBe(false);
  });

  it('restores the persisted favorite selection (issue #14)', () => {
    localStorage.setItem('home.favoriteAccounts', '[3]');
    const root = render();
    const row = Array.from(
      root.querySelectorAll('[data-testid="account-row"]'),
    ).find((candidate) => candidate.textContent?.includes('Conto corrente'))!;
    const star = row.querySelector('[data-testid="account-favorite"]')!;
    expect(star.classList.contains('is-favorite')).toBe(true);
    expect(star.getAttribute('aria-pressed')).toBe('true');

    // The other rows keep their empty stars.
    const others = Array.from(
      root.querySelectorAll('[data-testid="account-row"]'),
    ).filter((candidate) => candidate !== row);
    expect(
      others.every(
        (candidate) =>
          !candidate
            .querySelector('[data-testid="account-favorite"]')!
            .classList.contains('is-favorite'),
      ),
    ).toBe(true);
  });

  it('shows the empty state when the owned database has no accounts', () => {
    const fixture = TestBed.createComponent(AccountsComponent);
    http.expectOne('/api/v1/owned/currencies').flush([]);
    http.expectOne('/api/v1/owned/accounts').flush([]);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="xm-empty-state"]')?.textContent).toContain(
      'Nessun conto',
    );
  });

  it('shows the error card with retry when the API fails', () => {
    const fixture = TestBed.createComponent(AccountsComponent);
    // Grab both handles before flushing: forkJoin can cancel a sibling.
    const currenciesReq = http.expectOne('/api/v1/owned/currencies');
    const accountsReq = http.expectOne('/api/v1/owned/accounts');
    currenciesReq.flush([]);
    accountsReq.flush('boom', { status: 500, statusText: 'Server Error' });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="accounts-error"]')).toBeTruthy();
  });

  it('surfaces the backend message when the account save fails (issue #37)', async () => {
    const fixture = TestBed.createComponent(AccountsComponent);
    flushAll();
    fixture.detectChanges();

    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('[data-testid="accounts-new"]')!
      .click();
    fixture.detectChanges();
    const name = document.querySelector<HTMLInputElement>('[data-testid="dialog-name"]')!;
    name.value = 'Conto nuovo';
    name.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    // The save click only *schedules* the POST (afterClosed →
    // subscribe): the failure must reach the snackbar as the
    // backend's actionable message, not the generic key.
    (document.querySelector('[data-testid="dialog-save"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      http
        .expectOne(
          (request) => request.method === 'POST' && request.url === '/api/v1/owned/accounts',
        )
        .flush(
          {
            error: {
              code: 'invalid_parameter',
              message: 'invalid parameter: account name is empty',
            },
          },
          { status: 400, statusText: 'Bad Request' },
        );
    });
    fixture.detectChanges();
    await vi.waitFor(() => {
      const snackbar = document.querySelector('mat-snack-bar-container, .mdc-snackbar');
      expect(snackbar?.textContent).toContain('account name is empty');
    });
  });
});

// --- Dialog ------------------------------------------------------------------

describe('AccountDialogComponent', () => {
  function setup(data: AccountDialogData, closeSpy = vi.fn()) {
    TestBed.configureTestingModule({
      imports: [AccountDialogComponent, HttpClientTestingModule],
      providers: [
        provideZonelessChangeDetection(),
        { provide: MAT_DIALOG_DATA, useValue: data },
        { provide: MatDialogRef, useValue: { close: closeSpy } },
      ],
    });
    const fixture = TestBed.createComponent(AccountDialogComponent);
    fixture.detectChanges();
    return { fixture, closeSpy };
  }

  const CURRENCIES: OwnedCurrency[] = [EURO_CURRENCY];

  it('creates with a trimmed name and the selected currency (owned id)', () => {
    const { fixture, closeSpy } = setup({ account: null, currencies: CURRENCIES });
    const root = fixture.nativeElement as HTMLElement;
    const name = root.querySelector<HTMLInputElement>('[data-testid="dialog-name"]');
    name!.value = '  Nuovo conto  ';
    name!.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();

    expect(closeSpy).toHaveBeenCalledWith({
      input: {
        name: 'Nuovo conto',
        currency_id: null,
        account_kind: 'bank',
        institution: null,
        icon_id: null,
        icon_color: null,
      },
    });
  });

  it('pre-fills an edited account and trims a cleared institution to null', () => {
    const edited = account({
      id: 1,
      name: 'Conto corrente',
      institution: 'Banca di Test',
      currency_id: 43,
      currency_owned_id: 2,
    });
    const { fixture, closeSpy } = setup({ account: edited, currencies: CURRENCIES });
    const root = fixture.nativeElement as HTMLElement;

    const institution = root.querySelector<HTMLInputElement>('[data-testid="dialog-institution"]');
    expect(institution!.value).toBe('Banca di Test');
    institution!.value = '   ';
    institution!.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();
    expect(closeSpy).toHaveBeenCalledWith({
      input: {
        name: 'Conto corrente',
        currency_id: 2,
        account_kind: 'bank',
        institution: null,
        icon_id: null,
        icon_color: null,
      },
    });
  });

  it('flags an empty name as required', () => {
    const { fixture, closeSpy } = setup({ account: null, currencies: CURRENCIES });
    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();
    fixture.detectChanges();
    expect(closeSpy).not.toHaveBeenCalled();
    expect(root.querySelector('[data-testid="dialog-name-error"]')).toBeTruthy();
  });

  it('defaults to the bank kind, no currency, no institution and the default icon', () => {
    const { fixture } = setup({ account: null, currencies: CURRENCIES });
    const instance = fixture.componentInstance as unknown as {
      kind: { value: AccountKind };
      currencyId: { value: number | null };
      institution: { value: string };
      iconId: { value: string | null };
      kindOrder: readonly AccountKind[];
    };
    expect(instance.kindOrder).toEqual(ACCOUNT_KIND_ORDER);
    expect(instance.kind.value).toBe('bank');
    expect(instance.currencyId.value).toBeNull();
    expect(instance.institution.value).toBe('');
    expect(instance.iconId.value).toBeNull();
  });

  it('saves a chosen bank icon and a custom colour (Task 016 follow-up)', () => {
    const { fixture, closeSpy } = setup({ account: null, currencies: CURRENCIES });
    const root = fixture.nativeElement as HTMLElement;
    const instance = fixture.componentInstance as unknown as {
      iconId: { setValue: (v: string | null) => void };
      useSuggestedColor: { set: (v: boolean) => void };
      customColor: { set: (v: string) => void };
      banks: readonly { id: string }[];
    };

    // The picker offers every bank of the institution catalogue, plus
    // the null "default" entry.
    const select = root.querySelector('[data-testid="dialog-icon"]');
    expect(select).toBeTruthy();
    expect(instance.banks.length).toBe(23);

    const name = root.querySelector<HTMLInputElement>('[data-testid="dialog-name"]');
    name!.value = 'Conto Fineco';
    name!.dispatchEvent(new Event('input'));

    instance.iconId.setValue('fineco');
    instance.useSuggestedColor.set(false);
    instance.customColor.set('#123456');
    fixture.detectChanges();

    // Unchecking the suggested-colour box reveals the colour input and
    // the 32 px live preview — the bank logo tinted with the colour.
    const colorInput = root.querySelector<HTMLInputElement>('[data-testid="dialog-icon-color"]');
    expect(colorInput).toBeTruthy();
    expect(colorInput!.value).toBe('#123456');
    // Scoped to the colour row: the select's options also render logo
    // chips once the panel opens.
    const preview = root.querySelector('.icon-color-row .inst-chip .inst-mask') as HTMLElement;
    expect(preview.style.backgroundColor).toBe('#123456');

    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();
    expect(closeSpy).toHaveBeenCalledWith({
      input: {
        name: 'Conto Fineco',
        currency_id: null,
        account_kind: 'bank',
        institution: null,
        icon_id: 'fineco',
        icon_color: '#123456',
      },
    });
  });

  it('prefills an edited account’s stored icon and colour', () => {
    const edited = account({
      id: 7,
      name: 'Conto Fineco',
      icon_id: 'fineco',
      icon_color: '#009EDC',
    });
    const { fixture, closeSpy } = setup({ account: edited, currencies: CURRENCIES });
    const root = fixture.nativeElement as HTMLElement;

    const suggested = root.querySelector<HTMLInputElement>(
      '[data-testid="dialog-icon-color-suggested"] input',
    );
    expect(suggested!.checked).toBe(false);
    const colorInput = root.querySelector<HTMLInputElement>('[data-testid="dialog-icon-color"]');
    // happy-dom normalises `type=color` values to lower case.
    expect(colorInput!.value.toLowerCase()).toBe('#009edc');

    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();
    expect(closeSpy).toHaveBeenCalledWith({
      input: {
        name: 'Conto Fineco',
        // The picker's vocabulary is the owned id (issue #1), never
        // the source handle — 43 (hcrnc) maps to owned id 2.
        currency_id: 2,
        account_kind: 'bank',
        institution: null,
        icon_id: 'fineco',
        icon_color: '#009EDC',
      },
    });
  });

  it('creates a currency inline and selects it (issue #1)', async () => {
    const { fixture, closeSpy } = setup({ account: null, currencies: [] });
    const http = TestBed.inject(HttpTestingController);
    const root = fixture.nativeElement as HTMLElement;

    // «+» opens the inline creation form in place of the select.
    root.querySelector<HTMLButtonElement>('[data-testid="dialog-currency-new"]')!.click();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="dialog-currency-form"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="dialog-currency"]')).toBeNull();

    const name = root.querySelector<HTMLInputElement>('[data-testid="dialog-currency-name"]')!;
    name.value = 'Franco svizzero';
    name.dispatchEvent(new Event('input'));
    const iso = root.querySelector<HTMLInputElement>('[data-testid="dialog-currency-iso"]')!;
    iso.value = 'CHF';
    iso.dispatchEvent(new Event('input'));

    root.querySelector<HTMLButtonElement>('[data-testid="dialog-currency-save"]')!.click();
    await vi.waitFor(() => {
      const req = http.expectOne('/api/v1/owned/currencies');
      expect(req.request.body).toEqual({ name: 'Franco svizzero', iso_code: 'CHF', symbol: null });
      req.flush({
        id: 7,
        source_id: null,
        name: 'Franco svizzero',
        iso_code: 'CHF',
        symbol: null,
        account_count: 0,
      });
    });
    fixture.detectChanges();

    // The form closes, the new currency is selected.
    expect(root.querySelector('[data-testid="dialog-currency-form"]')).toBeNull();
    const instance = fixture.componentInstance as unknown as {
      currencyId: { value: number | null };
      currencies: () => OwnedCurrency[];
    };
    expect(instance.currencyId.value).toBe(7);
    expect(instance.currencies().map((c) => c.id)).toEqual([7]);

    const accountName = root.querySelector<HTMLInputElement>('[data-testid="dialog-name"]')!;
    accountName.value = 'Conto CHF';
    accountName.dispatchEvent(new Event('input'));
    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();
    expect(closeSpy).toHaveBeenCalledWith({
      input: {
        name: 'Conto CHF',
        currency_id: 7,
        account_kind: 'bank',
        institution: null,
        icon_id: null,
        icon_color: null,
      },
    });
  });

  it('surfaces a failed currency creation without losing the form', async () => {
    const { fixture } = setup({ account: null, currencies: [] });
    const http = TestBed.inject(HttpTestingController);
    const root = fixture.nativeElement as HTMLElement;

    root.querySelector<HTMLButtonElement>('[data-testid="dialog-currency-new"]')!.click();
    fixture.detectChanges();
    const name = root.querySelector<HTMLInputElement>('[data-testid="dialog-currency-name"]')!;
    name.value = 'Duplicata';
    name.dispatchEvent(new Event('input'));
    root.querySelector<HTMLButtonElement>('[data-testid="dialog-currency-save"]')!.click();
    await vi.waitFor(() => {
      http
        .expectOne('/api/v1/owned/currencies')
        .flush(
          {
            error: {
              code: 'in_use',
              message: 'in use: currency "Duplicata" already exists',
            },
          },
          { status: 409, statusText: 'Conflict' },
        );
    });
    fixture.detectChanges();
    await vi.waitFor(() => {
      const error = root.querySelector('[data-testid="dialog-currency-error"]');
      expect(error).toBeTruthy();
      // Issue #37: the error is the backend's actionable message, not
      // the transport's generic one.
      expect(error!.textContent).toContain('Duplicata');
    });
    // The form stays open for a retry.
    expect(root.querySelector('[data-testid="dialog-currency-form"]')).toBeTruthy();
  });
});

// --- Issue #39 (D14): the row context menu ----------------------------------

describe('AccountsComponent — row context menu (issue #39)', () => {
  let http: HttpTestingController;

  const ACCOUNTS: OwnedAccount[] = [
    account({ id: 3, name: 'Conto corrente', institution: 'Banca di Test', balance: 1439.75, transactions: 4 }),
    account({ id: 2, name: 'Conto investimento', account_kind: 'investment', balance: -120 }),
    account({ id: 1, name: 'Conto chiuso', closed: true, closed_on: '2026-12-20', balance: 10 }),
    account({ id: 4, name: 'Conto creato', source_id: null, account_kind: 'other' }),
  ];

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [AccountsComponent, HttpClientTestingModule],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        // The vitest default is the web side (IS_DESKTOP false); the
        // desktop behaviour is exercised through the token override.
        { provide: CONTEXT_MENU_ENABLED, useValue: true },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  function render(): HTMLElement {
    const fixture = TestBed.createComponent(AccountsComponent);
    http.expectOne('/api/v1/owned/currencies').flush([EURO_CURRENCY]);
    http.expectOne('/api/v1/owned/accounts').flush(ACCOUNTS);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  function rightClickRow(root: HTMLElement, name: string): void {
    const row = Array.from(root.querySelectorAll('[data-testid="account-row"]')).find(
      (candidate) => candidate.textContent?.includes(name),
    ) as HTMLElement;
    row.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: 12,
        clientY: 34,
      }),
    );
  }

  it('opens the row menu on right-click, anchored at the pointer', async () => {
    const root = render();
    rightClickRow(root, 'Conto corrente');

    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="account-ctx-transactions"]')).toBeTruthy();
      expect(document.querySelector('[data-testid="account-ctx-edit"]')).toBeTruthy();
      // An open account offers the close branch.
      expect(document.querySelector('[data-testid="account-ctx-close"]')).toBeTruthy();
    });

    // The anchor moved to the pointer: the menu opens under it.
    const span = root.querySelector('.ctx-anchor') as HTMLElement;
    expect(span.style.left).toBe('12px');
    expect(span.style.top).toBe('34px');
  });

  it('drives the existing actions: navigation and the closed-account branch', async () => {
    const root = render();
    const router = TestBed.inject(Router);
    const spy = vi.spyOn(router, 'navigate').mockResolvedValue(true);

    rightClickRow(root, 'Conto corrente');
    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="account-ctx-transactions"]')).toBeTruthy(),
    );
    (
      document.querySelector('[data-testid="account-ctx-transactions"]') as HTMLButtonElement
    ).click();
    expect(spy).toHaveBeenCalledWith(['/transactions'], { queryParams: { account: 3 } });

    // The closed account's menu carries the reopen branch instead.
    rightClickRow(root, 'Conto chiuso');
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="account-ctx-reopen"]')).toBeTruthy();
      expect(document.querySelector('[data-testid="account-ctx-close"]')).toBeNull();
    });
  });

  it('changes nothing on the ledger while the menu opens and dismisses', async () => {
    const root = render();
    expect(http.match(() => true).length).toBe(0);

    rightClickRow(root, 'Conto corrente');
    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="account-ctx-edit"]')).toBeTruthy(),
    );
    // Opening the menu is HTTP-free.
    expect(http.match(() => true).length).toBe(0);

    const panel = document.querySelector('.mat-mdc-menu-panel') as HTMLElement;
    // Material's menu switches on `keyCode` (ESCAPE = 27), not `key`:
    // a constructor-built KeyboardEvent leaves keyCode at 0 otherwise.
    panel.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }),
    );
    await vi.waitFor(() =>
      expect(document.querySelector('.mat-mdc-menu-panel')).toBeNull(),
    );
    expect(http.match(() => true).length).toBe(0);
  });
});