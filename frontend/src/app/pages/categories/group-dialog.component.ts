import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import {
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
  MAT_DIALOG_DATA,
} from '@angular/material/dialog';
import { MatButton } from '@angular/material/button';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatError, MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';

import { GroupInput, OwnedGroup } from '../../core/models';
import { SettingsService } from '../../core/settings.service';

/** Inputs handed to the dialog when it opens. */
export interface GroupDialogData {
  /** The group being edited, or `null` when creating. */
  group: OwnedGroup | null;
}

/** What the dialog resolves with when saved. */
export interface GroupDialogResult {
  input: GroupInput;
}

/**
 * Create/edit dialog for a category group (issue #28) — the payee
 * dialog minus the hidden flag: a group carries nothing but a name
 * (case-insensitively unique; the backend's 409 surfaces as a snackbar).
 */
@Component({
  selector: 'app-group-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    MatButton,
    ReactiveFormsModule,
    MatError,
    MatFormField,
    MatLabel,
    MatInput,
  ],
  templateUrl: './group-dialog.component.html',
  styles: [
    `
      .group-form {
        display: grid;
        gap: var(--xmoney-space-3, 12px);
        padding-block-end: var(--xmoney-space-2, 8px);
      }
    `,
  ],
})
export class GroupDialogComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly data = inject<GroupDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<GroupDialogComponent>);

  protected readonly title = computed(() =>
    this.data.group
      ? this.settings.t('categories.groups.dialog.editTitle')
      : this.settings.t('categories.groups.dialog.newTitle'),
  );

  protected readonly name = new FormControl<string>(this.data.group?.name ?? '', {
    nonNullable: true,
    validators: [Validators.required],
  });

  protected save(): void {
    if (this.name.invalid) {
      this.name.markAsTouched();
      return;
    }
    const input: GroupInput = { name: this.name.value.trim() };
    this.dialogRef.close({ input } satisfies GroupDialogResult);
  }

  protected cancel(): void {
    this.dialogRef.close();
  }
}