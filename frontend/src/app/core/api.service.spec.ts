import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import {
  HttpClientTestingModule,
  HttpTestingController,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { ApiService } from './api.service';
import { HealthResponse, OwnedAccount, RecordPage } from './models';

const HEALTH: HealthResponse = {
  status: 'ok',
  checks: [{ name: 'database_file', ok: true, detail: '61440 bytes' }],
};

describe('ApiService', () => {
  let http: HttpTestingController;
  let service: ApiService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
    });
    http = TestBed.inject(HttpTestingController);
    service = TestBed.inject(ApiService);
  });

  afterEach(() => http.verify());

  it('GETs the health endpoint', () => {
    service.health().subscribe((body) => expect(body).toEqual(HEALTH));
    const req = http.expectOne('/api/v1/health');
    expect(req.request.method).toBe('GET');
    req.flush(HEALTH);
  });

  it('GETs database info', () => {
    service.databaseInfo().subscribe();
    http.expectOne('/api/v1/database/info').flush({});
  });

  it('GETs the table list', () => {
    service.tables().subscribe((tables) => expect(tables).toHaveLength(1));
    http
      .expectOne('/api/v1/database/tables')
      .flush([{ name: 'TRN', kind: 'table', row_count: 7, column_count: 3, description: null }]);
  });

  it('URL-encodes awkward table names', () => {
    service.tableSchema('Odd"Name').subscribe();
    http
      .expectOne('/api/v1/database/tables/Odd%22Name/schema')
      .flush({ name: 'Odd"Name' });
  });

  it('builds records query parameters', () => {
    const page: RecordPage = {
      table: 'TRN',
      columns: ['htrn'],
      records: [{ htrn: 1 }],
      total: 1,
      limit: 10,
      offset: 20,
      order_by: 'dt',
      order_descending: true,
    };
    service
      .tableRecords('TRN', { limit: 10, offset: 20, order_by: 'dt', order: 'desc' })
      .subscribe((body) => expect(body).toEqual(page));
    const req = http.expectOne((r) => r.url === '/api/v1/database/tables/TRN/records');
    expect(req.request.params.get('limit')).toBe('10');
    expect(req.request.params.get('offset')).toBe('20');
    expect(req.request.params.get('order_by')).toBe('dt');
    expect(req.request.params.get('order')).toBe('desc');
    req.flush(page);
  });

  it('omits unset records parameters', () => {
    service.tableRecords('TRN').subscribe();
    const req = http.expectOne('/api/v1/database/tables/TRN/records');
    expect(req.request.params.keys()).toEqual([]);
    req.flush({});
  });

  it('GETs relationships', () => {
    service.relationships().subscribe();
    http.expectOne('/api/v1/database/relationships').flush([]);
  });

  // -- Domain endpoints (Task 002) ------------------------------------------

  it('GETs domain accounts', () => {
    const accounts = [
      { id: 1, name: 'Test corrente', currency: 43, closed: false, balance: 1439.75 },
    ];
    service.accounts().subscribe((body) => expect(body).toEqual(accounts));
    http.expectOne('/api/v1/domain/accounts').flush(accounts);
  });

  it('builds domain transaction query parameters', () => {
    service
      .transactions({ account: 1, category: 10, payee: 100, from: '2026-01-01', to: '2026-12-31', limit: 10, offset: 5 })
      .subscribe();
    const req = http.expectOne((r) => r.url === '/api/v1/domain/transactions');
    expect(req.request.params.get('account')).toBe('1');
    expect(req.request.params.get('category')).toBe('10');
    expect(req.request.params.get('payee')).toBe('100');
    expect(req.request.params.get('from')).toBe('2026-01-01');
    expect(req.request.params.get('to')).toBe('2026-12-31');
    expect(req.request.params.get('limit')).toBe('10');
    expect(req.request.params.get('offset')).toBe('5');
    req.flush({ transactions: [], total: 0, limit: 10, offset: 5 });
  });

  it('omits unset transaction parameters', () => {
    service.transactions().subscribe();
    const req = http.expectOne('/api/v1/domain/transactions');
    expect(req.request.params.keys()).toEqual([]);
    req.flush({ transactions: [], total: 0, limit: 50, offset: 0 });
  });

  it('GETs domain transfers with pagination', () => {
    service.transfers({ limit: 2 }).subscribe((page) => expect(page.total).toBe(2));
    const req = http.expectOne((r) => r.url === '/api/v1/domain/transfers');
    expect(req.request.params.get('limit')).toBe('2');
    expect(req.request.params.keys()).toEqual(['limit']);
    req.flush({ transfers: [], total: 2, limit: 2, offset: 0 });
  });

  it('GETs domain master data', () => {
    service.categories().subscribe((cats) => expect(cats[0].parent).toBe(10));
    http
      .expectOne('/api/v1/domain/categories')
      .flush([{ id: 11, name: 'Supermercato', parent: 10, level: 1, tax: false }]);
    service.payees().subscribe();
    http.expectOne('/api/v1/domain/payees').flush([]);
    service.currencies().subscribe((crncs) => expect(crncs[0].symbol).toBe('€'));
    http
      .expectOne('/api/v1/domain/currencies')
      .flush([{ id: 43, name: 'Euro', iso_code: 'EUR', symbol: '€' }]);
    service.securities().subscribe();
    http.expectOne('/api/v1/domain/securities').flush([]);
    service.budgets().subscribe((budgets) => expect(budgets[0].name).toBeNull());
    http
      .expectOne('/api/v1/domain/budgets')
      .flush([{ id: 2, name: null, start: null, end: null, items: [] }]);
  });

  it('exercises the owned account write paths (Task 006)', () => {
    const created: OwnedAccount = {
      id: 5,
      source_id: null,
      name: 'Nuovo conto',
      currency_id: null,
      currency_owned_id: null,
      currency_iso: null,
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
    };
    service.ownedAccounts().subscribe();
    http.expectOne('/api/v1/owned/accounts').flush([created]);

    service
      .createOwnedAccount({
        name: 'Nuovo conto',
        currency_id: null,
        account_kind: 'bank',
        institution: null,
        icon_id: 'account:bank-account',
        icon_color: null,
      })
      .subscribe((body) => expect(body.name).toBe('Nuovo conto'));
    const post = http.expectOne('/api/v1/owned/accounts');
    expect(post.request.method).toBe('POST');
    // The icon choice travels in the body (Task 016 follow-up).
    expect(post.request.body).toMatchObject({ icon_id: 'account:bank-account' });
    post.flush(created);

    service.updateOwnedAccount(5, { name: 'Rinominato', currency_id: 43, account_kind: 'cash', institution: null, icon_id: null, icon_color: null })
      .subscribe();
    const patch = http.expectOne('/api/v1/owned/accounts/5');
    expect(patch.request.method).toBe('PATCH');
    patch.flush({ ...created, name: 'Rinominato' });

    service.closeOwnedAccount(5).subscribe();
    http.expectOne('/api/v1/owned/accounts/5/close').flush(created);

    service.reopenOwnedAccount(5).subscribe();
    http.expectOne('/api/v1/owned/accounts/5/reopen').flush(created);
  });

  it('propagates HTTP errors', () => {
    service.health().subscribe({
      error: (err: HttpErrorResponse) => expect(err.status).toBe(404),
    });
    http.expectOne('/api/v1/health').flush(
      { error: { code: 'table_not_found', message: 'nope' } },
      { status: 404, statusText: 'Not Found' },
    );
  });

  it('exposes the HttpClient injectable', () => {
    expect(TestBed.inject(HttpClient)).toBeInstanceOf(HttpClient);
  });
});