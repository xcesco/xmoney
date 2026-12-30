/**
 * Desktop transport parity (issue #2 — Strategy B).
 *
 * Three contracts, three tests families:
 *
 * 1. **Prototype parity** — every method the REST `ApiService`
 *    declares is overridden by `TauriApiService` (a new REST method
 *    without its IPC twin fails here, not in the Windows smoke).
 * 2. **Error parity** — a rejected invoke carries the Rust
 *    `ApiError` (`{code, message}`); the wrapping reproduces the
 *    HTTP status + envelope so `isSourceMissing` works unchanged.
 * 3. **DTO parity** — payloads cross the boundary untouched: the
 *    fixtures pin the nullable fields (`icon_id`, `currency_id`),
 *    the money precision (`7392.68`) and the owned/`source_id`
 *    vocabulary the hand-mirrored `models.ts` promises.
 *
 * The `IS_DESKTOP` flag itself is a build-time define (false here);
 * the auth desktop branch ships covered by the Windows IPC contract
 * gate (issue #2 release gate 3), not by vitest.
 */
import { HttpErrorResponse } from '@angular/common/http';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { vi } from 'vitest';

import { ApiService, isSourceMissing } from './api.service';
import { OwnedAccount, TransactionStatus } from './models';
import { TauriApiService, TauriIpc } from './tauri-api.service';

/** The IPC seam fake: records every call, answers with `responder`. */
interface IpcFake {
  call: ReturnType<typeof vi.fn>;
  commands: () => string[];
  argsOf: (command: string) => Record<string, unknown> | undefined;
}

// The TestBed module is configured **once** per test (re-configuring
// after instantiation throws); the looped error-mapping test only
// swaps the responder and clears the recorded calls.
let responderRef: ((command: string, args: Record<string, unknown>) => unknown) | null = null;
let configured = false;
const commands: string[] = [];
const calls: Array<[string, Record<string, unknown>]> = [];
const call = vi.fn((command: string, args: Record<string, unknown> = {}) => {
  commands.push(command);
  calls.push([command, args]);
  return Promise.resolve(responderRef ? responderRef(command, args) : undefined);
});

function setupIpc(
  responder: (command: string, args: Record<string, unknown>) => unknown,
): IpcFake {
  responderRef = responder;
  commands.length = 0;
  calls.length = 0;
  if (!configured) {
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [{ provide: TauriIpc, useValue: { call } }],
    });
    configured = true;
  }
  return {
    call,
    commands: () => commands,
    argsOf: (command) => calls.find(([c]) => c === command)?.[1],
  };
}

/** A full owned-account row: every nullable field exercised. */
const ACCOUNT: OwnedAccount = {
  id: 7,
  source_id: null,
  name: 'Conto mio',
  currency_id: null,
  currency_iso: null,
  currency_owned_id: 1,
  account_kind: 'bank',
  institution: null,
  customer_ref: null,
  credit_limit: null,
  opening_balance: null,
  icon_id: null,
  icon_color: null,
  closed: false,
  closed_on: null,
  balance: 7392.68,
  transactions: 3,
};

describe('TauriApiService (desktop transport)', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    configured = false;
    responderRef = null;
  });

  it('overrides every REST method (prototype parity)', () => {
    const rest = Object.getOwnPropertyNames(ApiService.prototype).filter(
      (name) => name !== 'constructor',
    );
    // The inventory grows with every task; a silent regression to a
    // handful of methods must not pass.
    expect(rest.length).toBeGreaterThanOrEqual(70);
    for (const name of rest) {
      expect(
        Object.prototype.hasOwnProperty.call(TauriApiService.prototype, name),
        `${name} is not overridden`,
      ).toBe(true);
    }
  });

  it('maps the Rust error codes onto the HTTP statuses', async () => {
    const cases: Array<[string, number]> = [
      ['source_missing', 409],
      ['in_use', 409],
      ['not_found', 404],
      ['invalid_parameter', 400],
      ['wrong_password', 422],
      ['upload_too_large', 413],
      ['import_timeout', 504],
      ['database_not_found', 503],
      ['helper_failed', 500], // unmapped code
    ];
    for (const [code, status] of cases) {
      setupIpc(() => Promise.reject({ code, message: `probe ${code}` }));
      const api = TestBed.inject(TauriApiService);
      const error = await firstValueFrom(api.health()).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(HttpErrorResponse);
      expect((error as HttpErrorResponse).status, code).toBe(status);
      expect(
        (error as HttpErrorResponse).error,
        `${code} keeps the REST envelope shape`,
      ).toEqual({ error: { code, message: `probe ${code}` } });
    }
  });

  it('keeps isSourceMissing working on the desktop transport', async () => {
    setupIpc(() => Promise.reject({ code: 'source_missing', message: 'no source' }));
    const api = TestBed.inject(TauriApiService);
    const error = await firstValueFrom(api.ownedAccounts()).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(isSourceMissing(error)).toBe(true);
  });

  it('passes owned-account payloads through untouched (DTO parity)', async () => {
    const ipc = setupIpc(() => [ACCOUNT]);
    const api = TestBed.inject(TauriApiService);
    const rows = await firstValueFrom(api.ownedAccounts());
    expect(rows).toEqual([ACCOUNT]);
    // The nullable icon columns and the money precision survive the
    // boundary byte-for-byte (the same object identity the REST JSON
    // would reconstruct).
    expect(rows[0].icon_id).toBeNull();
    expect(rows[0].currency_owned_id).toBe(1);
    expect(rows[0].balance).toBe(7392.68);
    expect(ipc.commands()).toEqual(['owned_accounts']);
  });

  it('sends only the filters the caller set', async () => {
    const ipc = setupIpc(() => ({ rows: [], total: 0 }));
    const api = TestBed.inject(TauriApiService);
    await firstValueFrom(
      api.ownedTransactions({ limit: 5, status: 'cleared' as TransactionStatus }),
    );
    expect(ipc.argsOf('owned_transactions')).toEqual({ limit: 5, status: 'cleared' });
  });

  it('omits the from argument on the maximum history period', async () => {
    const ipc = setupIpc(() => ({
      from: '2026-01-01',
      to: '2026-12-29',
      account_id: null,
      points: [],
    }));
    const api = TestBed.inject(TauriApiService);
    await firstValueFrom(api.portfolioHistory(null, '2026-12-29'));
    // The maximum period sends only `to`: the Rust command's
    // `from: Option<String>` arrives as None and the persistence
    // layer anchors the earliest covered date (issue #9).
    expect(ipc.argsOf('owned_portfolio_history')).toEqual({ to: '2026-12-29' });
  });

  it('uploads the .mny file as base64 with its name and password', async () => {
    const ipc = setupIpc(() => ({ job_id: 'j1', status: 'previewed' }));
    const api = TestBed.inject(TauriApiService);
    const file = new File(['mny!'], 'vecchio.mny', { type: 'application/octet-stream' });
    await firstValueFrom(api.importPreview(file, 'gdif'));
    expect(ipc.argsOf('import_preview')).toEqual({
      filename: 'vecchio.mny',
      // 'mny!' → base64
      data: 'bW55IQ==',
      password: 'gdif',
    });
  });

  it('omits the password part when none was given', async () => {
    const ipc = setupIpc(() => ({ job_id: 'j1', status: 'previewed' }));
    const api = TestBed.inject(TauriApiService);
    const file = new File(['mny!'], 'plain.mny');
    await firstValueFrom(api.importPreview(file));
    expect(ipc.argsOf('import_preview')).toEqual({
      filename: 'plain.mny',
      data: 'bW55IQ==',
    });
  });

  it('records an occurrence through the IPC command', async () => {
    const recorded = { ...ACCOUNT, id: 99, name: 'Affitto registrato' };
    const ipc = setupIpc(() => recorded);
    const api = TestBed.inject(TauriApiService);
    const row = await firstValueFrom(api.recordOwnedOccurrence(42));
    expect(row).toBe(recorded);
    expect(ipc.argsOf('record_owned_occurrence')).toEqual({ id: 42 });
  });
});