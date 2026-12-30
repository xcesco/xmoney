import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import {
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
  MAT_DIALOG_DATA,
} from '@angular/material/dialog';
import { MatButton } from '@angular/material/button';
import { MatCheckbox } from '@angular/material/checkbox';

import { QUICK_ACTIONS, QuickActionId } from '../../core/quick-actions';
import { SettingsService } from '../../core/settings.service';

/** Inputs handed to the dialog when it opens. */
export interface QuickActionsDialogData {
  /** The current selection (a working copy is taken inside). */
  selected: readonly QuickActionId[];
}

/**
 * Customize dialog for the dashboard's frequent-operations card
 * (issue #13): one checkbox per supported action over a working copy —
 * the parent commits the selection on save and cancels leave the
 * storage untouched (the D11 dialog-edits-no-confirm family).
 */
@Component({
  selector: 'xm-quick-actions-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    MatButton,
    MatCheckbox,
  ],
  template: `
    <h2 mat-dialog-title data-testid="quick-actions-dialog-title">
      {{ settings.t('overview.quickActions.dialogTitle') }}
    </h2>
    <mat-dialog-content>
      <ul class="quick-actions-dialog">
        @for (action of actions; track action.id) {
          <li>
            <mat-checkbox
              [checked]="selected().includes(action.id)"
              (change)="toggle(action.id)"
              [attr.data-action]="action.id"
            >
              {{ settings.t(action.labelKey) }}
            </mat-checkbox>
            <p class="quick-actions-dialog__desc">
              {{ settings.t(action.descriptionKey) }}
            </p>
          </li>
        }
      </ul>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" (click)="cancel()" data-testid="quick-actions-cancel">
        {{ settings.t('common.cancel') }}
      </button>
      <button
        mat-flat-button
        type="button"
        (click)="save()"
        data-testid="quick-actions-save"
      >
        {{ settings.t('overview.quickActions.dialogSave') }}
      </button>
    </mat-dialog-actions>
  `,
  styles: [
    `
      .quick-actions-dialog {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;

        li:not(:last-child) {
          border-bottom: 1px solid var(--xmoney-border);
          padding-block: 0.25rem 0.5rem;
        }
      }

      .quick-actions-dialog__desc {
        margin: 0.1rem 0 0.35rem 2rem;
        font-size: 0.85rem;
        color: var(--xmoney-text-muted);
      }
    `,
  ],
})
export class QuickActionsDialogComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly actions = QUICK_ACTIONS;

  private readonly data = inject<QuickActionsDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<QuickActionsDialogComponent>);

  /** The working copy — toggles land here, `save()` commits them. */
  protected readonly selected = signal<QuickActionId[]>([...this.data.selected]);

  protected toggle(id: QuickActionId): void {
    const current = this.selected();
    this.selected.set(
      current.includes(id) ? current.filter((x) => x !== id) : [...current, id],
    );
  }

  protected save(): void {
    this.dialogRef.close(this.selected());
  }

  protected cancel(): void {
    this.dialogRef.close();
  }
}