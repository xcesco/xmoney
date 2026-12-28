import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';

import {
  ImportConfirmOutput,
  ImportJobView,
  ImportLineage,
  ImportPreview,
} from '../../core/models';
import { ImportComponent } from './import.component';

// --- Fixtures ---------------------------------------------------------------

const LINEAGES_URL = '/api/v1/owned/imports';
const IMPORT_URL = '/api/v1/owned/import';
const JOB_ID = 'job-237e4026ac1b-0';

function preview(overrides: Partial<ImportPreview> = {}): ImportPreview {
  return {
    job_id: JOB_ID,
    fingerprint: '419be13f' + '0'.repeat(56),
    filename: 'money_test.mny',
    bytes: 475_136,
    format: {
      engine: 'Standard Jet DB',
      version: 0,
      family: 'jet4',
      page_size: 4096,
      password_protected: false,
      format: 'V2000',
      format_family: 'JET4',
      product: 'Microsoft Money Plus',
    },
    tables: [
      { name: 'TRN', rows: 7, system: false },
      { name: 'MSysObjects', rows: 3, system: true },
    ],
    table_count: 2,
    row_count: 10,
    balances: [{ currency: 'EUR', total: -95_434.75, transactions: 7 }],
    warnings: [],
    skipped: [],
    conflict: null,
    ...overrides,
  };
}

function confirmOutput(overrides: Partial<ImportConfirmOutput> = {}): ImportConfirmOutput {
  return {
    job_id: JOB_ID,
    lineage_index: 1,
    promoted: true,
    promoted_to: '/source/money.sqlite',
    etl: { ran_at: '2026-12-28T14:53:01.000Z', migrated: [], checks: [], ok: true },
    ...overrides,
  };
}

function lineage(overrides: Partial<ImportLineage> = {}): ImportLineage {
  return {
    id: 1,
    lineage_index: 1,
    tag: 'money_test.mny',
    fingerprint: '419be13f' + '0'.repeat(56),
    filename: 'money_test.mny',
    source_path: '/source/money.sqlite',
    counts_json: '{"transactions":7,"accounts":4}',
    imported_at: '2026-12-28 14:53:01',
    ...overrides,
  };
}

// --- Import page --------------------------------------------------------------

describe('ImportComponent', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [ImportComponent, HttpClientTestingModule],
      providers: [provideZonelessChangeDetection()],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  /** Creates the component and flushes the constructor's lineage list. */
  function render(lineages: ImportLineage[] = []): {
    fixture: ReturnType<typeof TestBed.createComponent<ImportComponent>>;
    root: HTMLElement;
  } {
    const fixture = TestBed.createComponent(ImportComponent);
    http.expectOne(LINEAGES_URL).flush(lineages);
    fixture.detectChanges();
    return { fixture, root: fixture.nativeElement as HTMLElement };
  }

  /** Chooses a file through the hidden native input (happy-dom has no
   * picker): the `files` property is defined, then `change` fires. */
  function chooseFile(root: HTMLElement, name = 'money_test.mny'): void {
    const input = root.querySelector<HTMLInputElement>('[data-testid="file-input"]')!;
    const file = new File([new Uint8Array([0x00, 0x01, 0x02])], name);
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change'));
  }

  function click(root: HTMLElement, testId: string): HTMLButtonElement {
    const button = root.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!;
    button.click();
    return button;
  }

  it('renders the empty first state: no file, disabled preview, empty lineage', () => {
    const { root } = render();
    expect(root.querySelector('[data-testid="import-page"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="file-name"]')!.textContent).toContain('Scegli il file');
    expect(
      (root.querySelector('[data-testid="preview-button"]') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(root.querySelector('[data-testid="import-no-file"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="preview-card"]')).toBeNull();
    expect(root.querySelector('[data-testid="lineage-empty"]')).toBeTruthy();
  });

  it('previews the file: format, counts, balances and fingerprint', () => {
    const { fixture, root } = render();
    chooseFile(root);
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="file-name"]')!.textContent).toContain(
      'money_test.mny',
    );
    expect(
      (root.querySelector('[data-testid="preview-button"]') as HTMLButtonElement).disabled,
    ).toBe(false);

    click(root, 'preview-button');
    http.expectOne((req) => req.method === 'POST' && req.url === IMPORT_URL).flush(preview());
    fixture.detectChanges();

    const card = root.querySelector('[data-testid="preview-card"]')!;
    expect(card).toBeTruthy();
    expect(root.querySelector('[data-testid="preview-row-count"]')!.textContent).toContain('10');
    expect(root.querySelector('[data-testid="preview-table-count"]')!.textContent).toContain('2');
    expect(root.querySelector('[data-testid="preview-format"]')!.textContent).toContain('V2000');
    expect(root.querySelector('[data-testid="preview-format"]')!.textContent).toContain('JET4');
    // The grouped figure carries the Swiss apostrophe (ui/format.ts).
    expect(root.querySelector('[data-testid="preview-balances"]')!.textContent).toContain(
      "95'434,75",
    );
    expect(card.querySelector('[data-testid="preview-conflict"]')).toBeNull();
  });

  it('maps a wrong password (422) onto the friendly message', () => {
    const { fixture, root } = render();
    chooseFile(root, 'money_test_pw.mny');
    fixture.detectChanges();
    click(root, 'preview-button');
    http
      .expectOne((req) => req.method === 'POST' && req.url === IMPORT_URL)
      .flush(
        { error: { code: 'wrong_password', message: 'password richiesta' } },
        { status: 422, statusText: 'Unprocessable Entity' },
      );
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="import-error"]')!.textContent).toContain(
      'Password errata',
    );
    expect(root.querySelector('[data-testid="preview-card"]')).toBeNull();
  });

  it('maps an oversized upload (413) onto the budget message', () => {
    const { fixture, root } = render();
    chooseFile(root);
    fixture.detectChanges();
    click(root, 'preview-button');
    http
      .expectOne((req) => req.method === 'POST' && req.url === IMPORT_URL)
      .flush(
        { error: { code: 'upload_too_large', message: 'too big' } },
        { status: 413, statusText: 'Payload Too Large' },
      );
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="import-error"]')!.textContent).toContain(
      'troppo grande',
    );
  });

  it('shows the replay conflict banner when the fingerprint matches', () => {
    const { fixture, root } = render();
    chooseFile(root);
    fixture.detectChanges();
    click(root, 'preview-button');
    http
      .expectOne((req) => req.method === 'POST' && req.url === IMPORT_URL)
      .flush(
        preview({
          conflict: {
            lineage_index: 3,
            tag: 'money_test.mny',
            filename: 'money_test.mny',
            imported_at: '2026-12-27 09:00:00',
          },
        }),
      );
    fixture.detectChanges();
    const banner = root.querySelector('[data-testid="preview-conflict"]')!;
    expect(banner).toBeTruthy();
    expect(banner.textContent).toContain('File già importato');
    expect(banner.textContent).toContain('#3');
    expect(banner.textContent).toContain('419be13f');
  });

  it('confirms through D11: snackbar, status chip, reloaded lineage', async () => {
    const { fixture, root } = render();
    chooseFile(root);
    fixture.detectChanges();
    click(root, 'preview-button');
    http.expectOne((req) => req.method === 'POST' && req.url === IMPORT_URL).flush(preview());
    fixture.detectChanges();

    click(root, 'confirm-button');
    fixture.detectChanges();
    const dialog = document.querySelector('[data-testid="confirm-dialog"]')!;
    expect(dialog).toBeTruthy();
    expect(dialog.textContent).toContain('money_test.mny');

    (dialog.querySelector('[data-testid="confirm-accept"]') as HTMLButtonElement).click();
    // The confirm click only *schedules* the API call (afterClosed →
    // subscribe): the flush needs a waitFor (the D11 family).
    await vi.waitFor(() => {
      http.expectOne(`${IMPORT_URL}/${JOB_ID}/confirm`).flush(confirmOutput());
    });
    // The page reloads the lineage list after a successful import.
    await vi.waitFor(() => {
      http
        .expectOne((req) => req.method === 'GET' && req.url === LINEAGES_URL)
        .flush([lineage()]);
    });
    fixture.detectChanges();
    expect(document.querySelector('mat-snack-bar-container')?.textContent).toContain(
      'Importazione completata.',
    );
    expect(root.querySelector('[data-testid="preview-card"]')).toBeNull();
    expect(root.querySelector('[data-testid="job-status"]')!.textContent).toContain('Importato');
    const row = root.querySelector('[data-testid="lineage-table"] tr[data-lineage="1"]')!;
    expect(row).toBeTruthy();
    expect(row.textContent).toContain('money_test.mny');
    // counts_json 7 + 4 = 11 rows.
    expect(row.textContent).toContain('11');
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeNull();
    });
  });

  it('cancels the job: staging freed, cancelled badge, snackbar', async () => {
    const { fixture, root } = render();
    chooseFile(root);
    fixture.detectChanges();
    click(root, 'preview-button');
    http.expectOne((req) => req.method === 'POST' && req.url === IMPORT_URL).flush(preview());
    fixture.detectChanges();

    click(root, 'cancel-job-button');
    const view: ImportJobView = {
      id: JOB_ID,
      status: 'cancelled',
      created_unix: 0,
      error: null,
      preview: null,
    };
    await vi.waitFor(() => {
      http
        .expectOne((req) => req.method === 'POST' && req.url === `${IMPORT_URL}/${JOB_ID}/cancel`)
        .flush(view);
    });
    fixture.detectChanges();
    expect(document.querySelector('mat-snack-bar-container')?.textContent).toContain(
      'Job annullato.',
    );
    expect(root.querySelector('[data-testid="preview-card"]')).toBeNull();
    expect(root.querySelector('[data-testid="job-status"]')!.textContent).toContain('Annullato');
  });

  it('renders recorded imports with their summed row counts', () => {
    const { root } = render([
      lineage(),
      lineage({ id: 2, lineage_index: 2, tag: 'papa.mny', filename: 'papa.mny' }),
    ]);
    const rows = root.querySelectorAll('[data-testid="lineage-table"] tbody tr');
    expect(rows.length).toBe(2);
    expect(rows[0].getAttribute('data-lineage')).toBe('1');
    expect(rows[0].textContent).toContain('money_test.mny');
    expect(rows[0].textContent).toContain('2026-12-28 14:53:01');
    expect(rows[1].getAttribute('data-lineage')).toBe('2');
    expect(rows[1].textContent).toContain('papa.mny');
  });
});