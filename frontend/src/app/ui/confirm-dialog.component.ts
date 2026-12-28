import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import {
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
  MAT_DIALOG_DATA,
} from '@angular/material/dialog';
import { MatButton } from '@angular/material/button';

import { SettingsService } from '../core/settings.service';
import { XmTone } from './tone';

/** Payload handed to the generic confirmation dialog. */
export interface ConfirmDialogData {
  /** Question shown as the dialog title (translated by the caller). */
  title: string;
  /** Explanation of what will happen (may embed the entity's name). */
  message: string;
  /** Material Symbols glyph in the tone badge (default `help`). */
  icon?: string;
  /** Semantic tone colouring the icon badge (default `warning`). */
  tone?: XmTone;
  /** Overrides the default «Conferma»/«Confirm» action label. */
  confirmLabel?: string;
  /** Overrides the default «Annulla»/«Cancel» action label. */
  cancelLabel?: string;
}

/**
 * The generic confirmation dialog (UI kit): every state-changing
 * operation — closing an account, deleting a row, … — opens it before
 * acting. Resolves with `true` on confirm, `false` on cancel or
 * backdrop dismissal.
 */
@Component({
  selector: 'xm-confirm-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogTitle, MatDialogContent, MatDialogActions, MatButton],
  templateUrl: './confirm-dialog.component.html',
  styleUrl: './confirm-dialog.component.scss',
})
export class ConfirmDialogComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly data = inject<ConfirmDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<ConfirmDialogComponent>);

  protected readonly icon = this.data.icon ?? 'help';
  protected readonly tone: XmTone = this.data.tone ?? 'warning';

  protected readonly confirmLabel = this.data.confirmLabel ?? this.settings.t('common.confirm');
  protected readonly cancelLabel = this.data.cancelLabel ?? this.settings.t('common.cancel');

  protected accept(): void {
    this.dialogRef.close(true);
  }

  protected cancel(): void {
    this.dialogRef.close(false);
  }
}