import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { MatButton } from '@angular/material/button';
import { MatCard, MatCardContent, MatCardHeader, MatCardTitle } from '@angular/material/card';
import { MatFormField, MatHint, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatSnackBar } from '@angular/material/snack-bar';

import { ApiService } from '../../core/api.service';
import { TranslationKey } from '../../core/i18n';
import { ImportJobStatus, ImportLineage, ImportPreview } from '../../core/models';
import { SettingsService } from '../../core/settings.service';
import { AmountComponent } from '../../ui/amount.component';
import { ConfirmService } from '../../ui/confirm.service';
// The byte formatter lives with the dashboard (single source of truth);
// importing it here is fine — it is a plain function.
import { formatBytes } from '../overview/overview.component';

/** Maps an API error code onto its friendly message key (issue #1). */
const ERROR_KEYS: Readonly<Record<string, TranslationKey>> = {
  wrong_password: 'import.err.wrongPassword',
  corrupt_file: 'import.err.corruptFile',
  unsupported_format: 'import.err.unsupportedFormat',
  upload_too_large: 'import.err.uploadTooLarge',
  import_timeout: 'import.err.importTimeout',
  helper_failed: 'import.err.helperFailed',
};

/**
 * The Money import page (issue #1 — ADR-028): choose a `.mny` file
 * (plus its password when protected), preview the import job (format,
 * counts, balances-by-currency, skipped content, warnings, replay
 * conflict), confirm it through D11 or cancel it, and read the recorded
 * lineage. The original file is never modified.
 */
@Component({
  selector: 'app-import',
  imports: [
    MatButton,
    MatCard,
    MatCardContent,
    MatCardHeader,
    MatCardTitle,
    MatFormField,
    MatLabel,
    MatHint,
    MatInput,
    MatProgressSpinner,
    AmountComponent,
  ],
  templateUrl: './import.component.html',
  styleUrl: './import.component.scss',
})
export class ImportComponent {
  protected readonly api = inject(ApiService);
  protected readonly settings = inject(SettingsService);
  protected readonly confirm = inject(ConfirmService);
  private readonly snackbar = inject(MatSnackBar);
  // The no-argument `takeUntilDestroyed()` needs an injection context:
  // `loadLineages()` is re-invoked from a subscribe callback (post-
  // confirm reload), where the NG0203 trap bites (Task 006 lesson).
  private readonly destroyRef = inject(DestroyRef);

  protected readonly formatBytes = formatBytes;

  /** The chosen file (never uploaded until «Anteprima» is pressed). */
  protected readonly file = signal<File | null>(null);
  /** The optional file password — travels in the request, never on disk. */
  protected readonly password = signal('');

  protected readonly previewing = signal(false);
  protected readonly confirming = signal(false);
  protected readonly cancelling = signal(false);

  /** The latest preview of the chosen file, while a job is pending. */
  protected readonly preview = signal<ImportPreview | null>(null);
  /** The terminal status of a cancelled job (badge under the actions). */
  protected readonly jobStatus = signal<ImportJobStatus | null>(null);
  /** The friendly message of the last failed action (null when clear). */
  protected readonly error = signal<string | null>(null);

  /** The recorded imports (the lineage table), newest first. */
  protected readonly lineages = signal<ImportLineage[]>([]);

  constructor() {
    this.loadLineages();
  }

  // -- File & password --------------------------------------------------

  protected onFileChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files && input.files.length > 0 ? input.files[0] : null;
    this.file.set(file);
    // A new file invalidates any pending preview/job.
    this.preview.set(null);
    this.jobStatus.set(null);
    this.error.set(null);
  }

  protected onPasswordInput(event: Event): void {
    this.password.set((event.target as HTMLInputElement).value);
  }

  // -- Preview ------------------------------------------------------------

  protected previewFile(): void {
    const file = this.file();
    if (file === null) {
      return;
    }
    this.previewing.set(true);
    this.error.set(null);
    this.jobStatus.set(null);
    this.api
      .importPreview(file, this.password())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (preview) => {
          this.previewing.set(false);
          this.preview.set(preview);
        },
        error: (err: unknown) => {
          this.previewing.set(false);
          this.preview.set(null);
          this.error.set(this.errorLabel(err));
        },
      });
  }

  // -- Confirm (D11) & cancel ---------------------------------------------

  protected confirmPreview(): void {
    const preview = this.preview();
    if (preview === null) {
      return;
    }
    const name = preview.filename ?? preview.job_id;
    this.confirm
      .confirm({
        title: this.settings.t('import.confirmQuestion', { name }),
        message: this.settings.t('import.confirmMessage'),
        icon: 'upload_file',
        tone: 'info',
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((confirmed) => {
        if (!confirmed) {
          return;
        }
        this.confirming.set(true);
        this.api
          .confirmImport(preview.job_id)
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe({
            next: () => {
              this.confirming.set(false);
              this.preview.set(null);
              this.jobStatus.set('imported');
              this.notify(this.settings.t('import.done'));
              this.loadLineages();
            },
            error: (err: unknown) => {
              this.confirming.set(false);
              this.error.set(this.errorLabel(err));
            },
          });
      });
  }

  protected cancelJob(): void {
    const preview = this.preview();
    if (preview === null) {
      return;
    }
    this.cancelling.set(true);
    this.api
      .cancelImport(preview.job_id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (view) => {
          this.cancelling.set(false);
          this.preview.set(null);
          this.jobStatus.set(view.status);
          this.notify(this.settings.t('import.jobCancelled'));
        },
        error: () => {
          this.cancelling.set(false);
          this.notify(this.settings.t('import.cancelFailed'));
        },
      });
  }

  // -- Lineage --------------------------------------------------------------

  private loadLineages(): void {
    this.api
      .importLineages()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (list) => this.lineages.set(list),
        // A failure here only empties the table (the upload flow is the
        // page's own concern).
        error: () => this.lineages.set([]),
      });
  }

  /** Sum of the per-table upsert counts recorded in the lineage. */
  protected countsTotal(lineage: ImportLineage): number {
    try {
      const parsed: Record<string, number> = JSON.parse(lineage.counts_json);
      return Object.values(parsed).reduce((sum, rows) => sum + rows, 0);
    } catch {
      return 0;
    }
  }

  // -- Presentation helpers ---------------------------------------------------

  /** «job-ab12cd34…» — the fingerprint's head (full value in the facts). */
  protected shortFingerprint(fingerprint: string): string {
    return `${fingerprint.slice(0, 12)}…`;
  }

  /** Typed i18n: the concatenation trap (TS2345) routes through a cast. */
  protected statusLabel(status: ImportJobStatus): string {
    const key = `import.status.${status}` as TranslationKey;
    return this.settings.t(key);
  }

  /** Maps the API error envelope onto the friendly message. */
  protected errorLabel(err: unknown): string {
    const code =
      err instanceof HttpErrorResponse
        ? (err.error as { error?: { code?: string } } | null)?.error?.code
        : undefined;
    return this.settings.t(ERROR_KEYS[code ?? ''] ?? 'import.err.unknown');
  }

  private notify(message: string): void {
    this.snackbar.open(message, this.settings.t('common.ok'), {
      duration: 4000,
      panelClass: 'xm-snackbar',
    });
  }
}