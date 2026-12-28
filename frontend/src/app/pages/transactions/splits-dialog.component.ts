import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
  MAT_DIALOG_DATA,
} from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatButton, MatIconButton } from '@angular/material/button';
import {
  FormControl,
  ReactiveFormsModule,
  ValidatorFn,
} from '@angular/forms';
import { MatError, MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatOption, MatSelect } from '@angular/material/select';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatTooltip } from '@angular/material/tooltip';
import { finalize } from 'rxjs';

import { ApiService } from '../../core/api.service';
import { SettingsService } from '../../core/settings.service';
import {
  OwnedCategory,
  OwnedTransaction,
  SplitInput,
  TransactionSplit,
} from '../../core/models';
import { ConfirmService } from '../../ui/confirm.service';
import { AmountComponent } from '../../ui/amount.component';

/** Inputs handed to the splits dialog when it opens. */
export interface SplitsDialogData {
  /** The transaction whose splits are managed. */
  transaction: OwnedTransaction;
  /** Categories from the owned database (the filter dropdown's list). */
  categories: OwnedCategory[];
}

/**
 * Splits dialog (Task 007): lists the splits of one transaction, adds
 * new ones (category optional, amount required, memo optional) and
 * removes them through the generic confirmation dialog (D11). Splits are
 * XMoney's own feature — the source `TRN_SPLIT` table is empty.
 */

/** The amount must be a finite number; a locale comma decimal is allowed. */
const finiteAmount: ValidatorFn = (control) => {
  const raw = String(control.value ?? '')
    .trim()
    .replace(',', '.');
  return raw.length > 0 && Number.isFinite(Number(raw)) ? null : { amountInvalid: true };
};
@Component({
  selector: 'app-splits-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AmountComponent,
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    MatButton,
    MatIconButton,
    ReactiveFormsModule,
    MatError,
    MatFormField,
    MatLabel,
    MatInput,
    MatOption,
    MatSelect,
    MatProgressSpinner,
    MatTooltip,
  ],
  template: `
    <h2 mat-dialog-title>
      <span class="material-symbols-outlined" aria-hidden="true">call_split</span>
      {{ settings.t('transactions.splits.title') }}
    </h2>
    <mat-dialog-content>
      <p class="splits-context" data-testid="splits-context">
        {{ data.transaction.date ?? settings.t('transactions.noDate') }} ·
        {{ data.transaction.account_name }} —
        <xm-amount
          [value]="data.transaction.amount"
          [currency]="data.transaction.currency_iso"
        />
      </p>

      @if (loading()) {
        <div class="splits-loading" data-testid="splits-loading">
          <mat-progress-spinner mode="indeterminate" diameter="32" />
        </div>
      } @else if (errorMessage()) {
        <p class="splits-error" data-testid="splits-error">
          {{ settings.t('common.error') }}: {{ errorMessage() }}
        </p>
        <button mat-stroked-button type="button" (click)="reload()">
          {{ settings.t('common.retry') }}
        </button>
      } @else {
        @if (splits().length === 0) {
          <p class="splits-empty" data-testid="splits-empty">
            {{ settings.t('transactions.splits.empty') }}
          </p>
        } @else {
          <ul class="split-list">
            @for (split of splits(); track split.id) {
              <li class="split-row" data-testid="split-row">
                <span class="split-row__category">
                  {{ split.category_name ?? settings.t('transactions.splits.noCategory') }}
                </span>
                @if (split.memo) {
                  <span class="split-row__memo">{{ split.memo }}</span>
                }
                <span class="split-row__spacer"></span>
                <xm-amount [value]="split.amount" [currency]="data.transaction.currency_iso" />
                <button
                  mat-icon-button
                  type="button"
                  [matTooltip]="settings.t('transactions.splits.remove')"
                  (click)="remove(split)"
                  data-testid="split-remove"
                >
                  <span class="material-symbols-outlined" aria-hidden="true">delete</span>
                </button>
              </li>
            }
          </ul>
          <p class="split-total" data-testid="split-total">
            {{ settings.t('transactions.splits.total') }}:
            <xm-amount [value]="splitTotal()" [currency]="data.transaction.currency_iso" />
          </p>
        }

        <form class="split-form">
          <h3>{{ settings.t('transactions.splits.add') }}</h3>
          <mat-form-field subscriptSizing="dynamic">
            <mat-label>{{ settings.t('transactions.splits.category') }}</mat-label>
            <mat-select [formControl]="categoryControl" data-testid="splits-add-category">
              <mat-option [value]="null">
                {{ settings.t('transactions.splits.noCategory') }}
              </mat-option>
              @for (category of data.categories; track category.id) {
                <mat-option [value]="category.id">{{ category.name }}</mat-option>
              }
            </mat-select>
          </mat-form-field>
          <mat-form-field subscriptSizing="dynamic">
            <mat-label>{{ settings.t('transactions.splits.amount') }}</mat-label>
            <input
              matInput
              type="text"
              inputmode="decimal"
              [formControl]="amountControl"
              data-testid="splits-add-amount"
            />
            <mat-error>
              {{ settings.t('transactions.splits.amountError') }}
            </mat-error>
          </mat-form-field>
          <mat-form-field subscriptSizing="dynamic">
            <mat-label>{{ settings.t('transactions.splits.memo') }}</mat-label>
            <input
              matInput
              type="text"
              [formControl]="memoControl"
              [placeholder]="settings.t('transactions.splits.memoPlaceholder')"
              data-testid="splits-add-memo"
            />
          </mat-form-field>
          <button mat-flat-button type="button" (click)="add()" data-testid="splits-add">
            {{ settings.t('transactions.splits.addButton') }}
          </button>
        </form>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-stroked-button type="button" (click)="close()" data-testid="splits-close">
        {{ settings.t('transactions.splits.close') }}
      </button>
    </mat-dialog-actions>
  `,
  styles: [
    `
      h2[mat-dialog-title] {
        display: flex;
        align-items: center;
        gap: var(--xmoney-space-2);

        .material-symbols-outlined {
          color: var(--xmoney-primary);
        }
      }

      .splits-context {
        display: flex;
        align-items: center;
        gap: var(--xmoney-space-2);
        flex-wrap: wrap;
        margin: 0 0 var(--xmoney-space-3);
        font-size: var(--xmoney-text-sm-size);
        color: var(--xmoney-text-muted);
      }

      .splits-loading {
        display: flex;
        justify-content: center;
        padding-block: var(--xmoney-space-4);
      }

      .splits-error {
        margin: 0 0 var(--xmoney-space-2);
        font-size: var(--xmoney-text-sm-size);
        color: var(--xmoney-negative);
      }

      .splits-empty {
        margin: 0 0 var(--xmoney-space-3);
        font-size: var(--xmoney-text-sm-size);
        color: var(--xmoney-text-muted);
      }

      .split-list {
        margin: 0 0 var(--xmoney-space-2);
        padding: 0;
        list-style: none;
        border: 1px solid var(--xmoney-border);
        border-radius: var(--xmoney-radius-md);
        overflow: hidden;
      }

      .split-row {
        display: flex;
        align-items: center;
        gap: var(--xmoney-space-2);
        padding: var(--xmoney-space-1) var(--xmoney-space-2);
        font-size: var(--xmoney-text-sm-size);

        & + & {
          border-top: 1px solid var(--xmoney-border);
        }

        &__category {
          font-weight: var(--xmoney-weight-medium);
        }

        &__memo {
          font-size: var(--xmoney-text-xs-size);
          color: var(--xmoney-text-muted);
        }

        &__spacer {
          flex: 1;
        }
      }

      .split-total {
        display: flex;
        align-items: center;
        gap: var(--xmoney-space-2);
        margin: 0 0 var(--xmoney-space-3);
        font-size: var(--xmoney-text-xs-size);
        color: var(--xmoney-text-muted);
      }

      .split-form {
        display: grid;
        gap: var(--xmoney-space-2);
        padding-block-start: var(--xmoney-space-2);
        border-top: 1px solid var(--xmoney-border);

        h3 {
          margin: 0;
          font-size: var(--xmoney-text-sm-size);
          font-weight: var(--xmoney-weight-semibold);
        }
      }
    `,
  ],
})
export class SplitsDialogComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly data = inject<SplitsDialogData>(MAT_DIALOG_DATA);
  private readonly api = inject(ApiService);
  private readonly snackbar = inject(MatSnackBar);
  private readonly confirmService = inject(ConfirmService);
  private readonly dialogRef = inject(MatDialogRef<SplitsDialogComponent>);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly splits = signal<TransactionSplit[]>([]);
  protected readonly loading = signal(true);
  protected readonly errorMessage = signal<string | null>(null);

  protected readonly categoryControl = new FormControl<number | null>(null);
  protected readonly amountControl = new FormControl<string>('', {
    nonNullable: true,
    validators: [finiteAmount],
  });
  protected readonly memoControl = new FormControl<string>('', { nonNullable: true });

  protected readonly splitTotal = computed(() =>
    this.splits().reduce((sum, split) => sum + split.amount, 0),
  );

  constructor() {
    this.reload();
  }

  protected reload(): void {
    this.loading.set(true);
    this.errorMessage.set(null);
    this.api
      .transactionSplits(this.data.transaction.id)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.loading.set(false)),
      )
      .subscribe({
        next: (splits) => this.splits.set(splits),
        error: (err: unknown) => {
          this.errorMessage.set(err instanceof Error ? err.message : String(err));
        },
      });
  }

  protected add(): void {
    if (this.amountControl.invalid) {
      this.amountControl.markAsTouched();
      return;
    }
    const input: SplitInput = {
      category_id: this.categoryControl.value,
      amount: Number(this.amountControl.value.trim().replace(',', '.')),
      memo: this.memoControl.value.trim() || null,
    };
    this.api.addSplit(this.data.transaction.id, input).subscribe({
      next: () => {
        this.notify(this.settings.t('transactions.splits.added'));
        this.categoryControl.reset(null);
        this.amountControl.setValue('', { emitEvent: false });
        this.memoControl.setValue('', { emitEvent: false });
        this.reload();
      },
      error: () => this.notify(this.settings.t('transactions.actionFailed')),
    });
  }

  /** Removes a split through the generic confirmation dialog (D11). */
  protected remove(split: TransactionSplit): void {
    this.confirmService
      .confirm({
        title: this.settings.t('transactions.splits.removeConfirm.title'),
        message: this.settings.t('transactions.splits.removeConfirm.message'),
        icon: 'delete',
        tone: 'warning',
      })
      .subscribe((confirmed) => {
        if (!confirmed) return;
        this.api.removeSplit(split.id).subscribe({
          next: () => {
            this.notify(this.settings.t('transactions.splits.removed'));
            this.reload();
          },
          error: () => this.notify(this.settings.t('transactions.actionFailed')),
        });
      });
  }

  protected close(): void {
    this.dialogRef.close();
  }

  private notify(message: string): void {
    this.snackbar.open(message, this.settings.t('common.ok'), {
      duration: 4000,
      panelClass: 'xm-snackbar',
    });
  }
}