import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';

import { BackupInfo } from '../../core/models';
import { SettingsComponent } from './settings.component';

// --- Fixtures ---------------------------------------------------------------

function backup(overrides: Partial<BackupInfo> = {}): BackupInfo {
  return {
    name: 'xmoney-20261226-170500.sqlite',
    size_bytes: 1_258_291, // 1.2 MB
    created_at: '2026-12-26T17:05:00Z',
    ...overrides,
  };
}

const BACKUPS: BackupInfo[] = [
  backup(),
  backup({
    name: 'xmoney-20260101-000001.sqlite',
    size_bytes: 2048,
    created_at: '2026-01-01T00:00:01Z',
  }),
];

const LIST_URL = '/api/v1/owned/backups';

// --- Settings page -----------------------------------------------------------

describe('SettingsComponent', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [SettingsComponent, HttpClientTestingModule],
      providers: [provideZonelessChangeDetection()],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  /** Creates the component and flushes the constructor's initial list. */
  function render(list: BackupInfo[] = []): HTMLElement {
    const fixture = TestBed.createComponent(SettingsComponent);
    http.expectOne(LIST_URL).flush(list);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  const rows = (root: HTMLElement): NodeListOf<Element> =>
    root.querySelectorAll('[data-testid="backup-list"] .backup-row');

  it('renders the backup card with the empty state before the first backup', () => {
    const root = render();
    expect(root.querySelector('[data-testid="backup-card"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="backup-empty"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="backup-run"]')).toBeTruthy();
    expect(rows(root).length).toBe(0);
  });

  it('lists backups newest first with a humanised stamp and size', () => {
    const root = render(BACKUPS);
    const list = rows(root);
    expect(list.length).toBe(2);
    // The backend orders newest first; the row keeps the name as data.
    expect(list[0].getAttribute('data-name')).toBe('xmoney-20261226-170500.sqlite');
    expect(list[0].textContent).toContain('2026-12-26 17:05');
    expect(list[0].textContent).toContain('1,2 MB');
    expect(list[1].getAttribute('data-name')).toBe('xmoney-20260101-000001.sqlite');
    expect(list[1].textContent).toContain('2026-01-01 00:00');
    expect(list[1].textContent).toContain('2 kB');
    expect(root.querySelector('[data-testid="backup-empty"]')).toBeNull();
  });

  it('runs a backup: busy state, snackbar, reloaded list', async () => {
    const fixture = TestBed.createComponent(SettingsComponent);
    http.expectOne(LIST_URL).flush([]);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const run = root.querySelector<HTMLButtonElement>('[data-testid="backup-run"]')!;

    run.click();
    fixture.detectChanges();
    // The create request is in flight: the button disables and says so.
    expect(run.disabled).toBe(true);
    expect(run.textContent).toContain('Backup in corso');

    await vi.waitFor(() => {
      http
        .expectOne((req) => req.method === 'POST' && req.url === LIST_URL)
        .flush(backup());
    });
    // The page reloads the list after a successful backup.
    await vi.waitFor(() => {
      http.expectOne((req) => req.method === 'GET' && req.url === LIST_URL).flush([backup()]);
    });
    fixture.detectChanges();
    expect(document.querySelector('mat-snack-bar-container')?.textContent).toContain(
      'Backup creato.',
    );
    expect(rows(root).length).toBe(1);
    expect(run.disabled).toBe(false);
  });

  it('restores a backup through the D11 confirm', async () => {
    const fixture = TestBed.createComponent(SettingsComponent);
    http.expectOne(LIST_URL).flush(BACKUPS);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    root.querySelector<HTMLButtonElement>('[data-testid="backup-restore"]')!.click();
    fixture.detectChanges();
    const dialog = document.querySelector('[data-testid="confirm-dialog"]');
    expect(dialog).toBeTruthy();
    // The question names the backup (translated title with {name}).
    expect(dialog!.textContent).toContain('xmoney-20261226-170500.sqlite');

    (dialog!.querySelector('[data-testid="confirm-accept"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      http
        .expectOne(`${LIST_URL}/xmoney-20261226-170500.sqlite/restore`)
        .flush(backup());
    });
    await vi.waitFor(() => {
      http.expectOne((req) => req.method === 'GET' && req.url === LIST_URL).flush(BACKUPS);
    });
    fixture.detectChanges();
    expect(document.querySelector('mat-snack-bar-container')?.textContent).toContain(
      'Database ripristinato.',
    );
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeNull();
    });
  });

  it('leaves the database alone when the confirm is cancelled', async () => {
    const fixture = TestBed.createComponent(SettingsComponent);
    http.expectOne(LIST_URL).flush(BACKUPS);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    root.querySelector<HTMLButtonElement>('[data-testid="backup-restore"]')!.click();
    fixture.detectChanges();
    const dialog = document.querySelector('[data-testid="confirm-dialog"]')!;
    (dialog.querySelector('[data-testid="confirm-cancel"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeNull();
    });
    // No POST: the initial list request was the only one (verify()).
  });

  it('notifies when the list fails', () => {
    const fixture = TestBed.createComponent(SettingsComponent);
    // A custom status needs statusText too (the flush-removes-request trap).
    http.expectOne(LIST_URL).flush(null, { status: 500, statusText: 'Server Error' });
    fixture.detectChanges();
    expect(document.querySelector('mat-snack-bar-container')?.textContent).toContain(
      'Operazione di backup non riuscita.',
    );
  });
});