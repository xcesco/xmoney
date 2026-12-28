import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import {
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
  MAT_DIALOG_DATA,
} from '@angular/material/dialog';
import { MatButton } from '@angular/material/button';
import {
  FormControl,
  ReactiveFormsModule,
  Validators,
} from '@angular/forms';
import { MatCheckbox } from '@angular/material/checkbox';
import { MatError, MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';

import { OwnedPayee, PayeeInput } from '../../core/models';
import { SettingsService } from '../../core/settings.service';

/** Inputs handed to the dialog when it opens. */
export interface PayeeDialogData {
  /** The payee being edited, or `null` when creating. */
  payee: OwnedPayee | null;
}

/** What the dialog resolves with when saved. */
export interface PayeeDialogResult {
  input: PayeeInput;
}

/**
 * Create/edit dialog for a payee (Task 008). Name is required and
 * trimmed; `hidden` mirrors XMoney's `PAY.fHidden` (hidden from the
 * pick lists, never from the register).
 */
@Component({
  selector: 'app-payee-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    MatButton,
    MatCheckbox,
    ReactiveFormsModule,
    MatError,
    MatFormField,
    MatLabel,
    MatInput,
  ],
  templateUrl: './payee-dialog.component.html',
  styles: [
    `
      .payee-form {
        display: grid;
        gap: var(--xmoney-space-3, 12px);
        padding-block-end: var(--xmoney-space-2, 8px);
      }
    `,
  ],
})
export class PayeeDialogComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly data = inject<PayeeDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<PayeeDialogComponent>);

  protected readonly title = computed(() =>
    this.data.payee
      ? this.settings.t('categories.payees.dialog.editTitle')
      : this.settings.t('categories.payees.dialog.newTitle'),
  );

  protected readonly name = new FormControl<string>(this.data.payee?.name ?? '', {
    nonNullable: true,
    validators: [Validators.required],
  });

  protected readonly hidden = new FormControl<boolean>(this.data.payee?.hidden ?? false, {
    nonNullable: true,
  });

  protected save(): void {
    if (this.name.invalid) {
      this.name.markAsTouched();
      return;
    }
    const input: PayeeInput = {
      name: this.name.value.trim(),
      hidden: this.hidden.value,
    };
    this.dialogRef.close({ input } satisfies PayeeDialogResult);
  }

  protected cancel(): void {
    this.dialogRef.close();
  }
}