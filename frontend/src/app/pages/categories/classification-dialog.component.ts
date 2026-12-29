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

import { ClassificationInput, OwnedClassification } from '../../core/models';
import { SettingsService } from '../../core/settings.service';

/** Inputs handed to the dialog when it opens. */
export interface ClassificationDialogData {
  /** The dimension being edited, or `null` when creating. */
  classification: OwnedClassification | null;
}

/** What the dialog resolves with when saved. */
export interface ClassificationDialogResult {
  input: ClassificationInput;
}

/**
 * Create/edit dialog for a classification dimension (issue #30) — the
 * group dialog verbatim: a dimension carries nothing but a name
 * (case-insensitively unique; the backend's 409 surfaces as a snackbar).
 */
@Component({
  selector: 'app-classification-dialog',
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
  templateUrl: './classification-dialog.component.html',
  styles: [
    `
      .classification-form {
        display: grid;
        gap: var(--xmoney-space-3, 12px);
        padding-block-end: var(--xmoney-space-2, 8px);
      }
    `,
  ],
})
export class ClassificationDialogComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly data = inject<ClassificationDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<ClassificationDialogComponent>);

  protected readonly title = computed(() =>
    this.data.classification
      ? this.settings.t('categories.classifications.dialog.editTitle')
      : this.settings.t('categories.classifications.dialog.newTitle'),
  );

  protected readonly name = new FormControl<string>(this.data.classification?.name ?? '', {
    nonNullable: true,
    validators: [Validators.required],
  });

  protected save(): void {
    if (this.name.invalid) {
      this.name.markAsTouched();
      return;
    }
    const input: ClassificationInput = { name: this.name.value.trim() };
    this.dialogRef.close({ input } satisfies ClassificationDialogResult);
  }

  protected cancel(): void {
    this.dialogRef.close();
  }
}