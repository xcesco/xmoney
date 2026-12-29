import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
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
import { MatOption, MatSelect } from '@angular/material/select';

import {
  ClassificationItemInput,
  OwnedClassification,
  OwnedClassificationItem,
} from '../../core/models';
import { SettingsService } from '../../core/settings.service';

/** Inputs handed to the dialog when it opens. */
export interface ClassificationItemDialogData {
  /** The item being edited, or `null` when creating. */
  item: OwnedClassificationItem | null;
  /** Every dimension (the picker's vocabulary). */
  classifications: OwnedClassification[];
  /** Every item — the parent picker filters them by dimension. */
  items: OwnedClassificationItem[];
}

/** What the dialog resolves with when saved. */
export interface ClassificationItemDialogResult {
  input: ClassificationItemInput;
}

/**
 * Create/edit dialog for a classification item (issue #30): a name,
 * the dimension it belongs to and — optionally — a parent **inside
 * the same dimension** (the backend rejects a cross-dimension parent
 * with a 400 and a cycle with a 400; the picker never offers either).
 */
@Component({
  selector: 'app-classification-item-dialog',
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
    MatOption,
    MatSelect,
  ],
  templateUrl: './classification-item-dialog.component.html',
  styles: [
    `
      .item-form {
        display: grid;
        gap: var(--xmoney-space-3, 12px);
        padding-block-end: var(--xmoney-space-2, 8px);
      }
    `,
  ],
})
export class ClassificationItemDialogComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly data = inject<ClassificationItemDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<ClassificationItemDialogComponent>);

  protected readonly title = computed(() =>
    this.data.item
      ? this.settings.t('categories.classifications.item.dialog.editTitle')
      : this.settings.t('categories.classifications.item.dialog.newTitle'),
  );

  protected readonly name = new FormControl<string>(this.data.item?.name ?? '', {
    nonNullable: true,
    validators: [Validators.required],
  });

  protected readonly classificationId = new FormControl<number | null>(
    this.data.item?.classification_id ?? null,
    { validators: [Validators.required] },
  );

  protected readonly parentId = new FormControl<number | null>(this.data.item?.parent_id ?? null);

  /**
   * A computed NEVER tracks `FormControl.value` (a plain property —
   * the ADR-017/#38 family): the browser read `parentCandidates()`
   * once with a null control, cached `[]`, and the option click never
   * invalidated it (the e2e caught it — vitest passed because the
   * first lazy read happened after `setValue`). Mirror the control
   * through `valueChanges` so the computeds below track it.
   */
  private readonly classificationIdValue = toSignal(this.classificationId.valueChanges, {
    initialValue: this.classificationId.value,
  });

  /** The currently selected dimension (null until the user picks). */
  protected readonly selectedClassification = computed(
    () =>
      this.data.classifications.find(
        (classification) => classification.id === this.classificationIdValue(),
      ) ?? null,
  );

  /** Parent candidates: items of the SELECTED dimension, self excluded. */
  protected readonly parentCandidates = computed(() => {
    const dimension = this.selectedClassification();
    if (dimension === null) return [];
    return this.data.items.filter(
      (item) =>
        item.classification_id === dimension.id && item.id !== this.data.item?.id,
    );
  });

  /** Switching the dimension resets the parent (a stale cross-dimension
   *  pick would 400 on save). */
  protected onClassificationChange(): void {
    this.parentId.setValue(null);
  }

  protected save(): void {
    this.classificationId.markAsTouched();
    if (this.name.invalid || this.classificationId.invalid) {
      this.name.markAsTouched();
      return;
    }
    const input: ClassificationItemInput = {
      name: this.name.value.trim(),
      classification_id: this.classificationId.value as number,
      parent_id: this.parentId.value,
    };
    this.dialogRef.close({ input } satisfies ClassificationItemDialogResult);
  }

  protected cancel(): void {
    this.dialogRef.close();
  }
}