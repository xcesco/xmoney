import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import {
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
  MAT_DIALOG_DATA,
} from '@angular/material/dialog';
import { MatButton } from '@angular/material/button';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { MatFormField, MatLabel } from '@angular/material/form-field';
import { MatOption, MatSelect } from '@angular/material/select';

import { CategoryInput, OwnedCategory } from '../../core/models';
import { SettingsService } from '../../core/settings.service';
import { XMoneyIconComponent } from '../../ui/xmoney-icon.component';
import { collectDescendantIds } from './category-dialog.component';

/** Inputs handed to the dialog when it opens. */
export interface CategoryMoveDialogData {
  /** The category being moved («Sposta», issue #29). */
  category: OwnedCategory;
  /** Every owned category — the parent picker offers them all. */
  categories: OwnedCategory[];
}

/** What the dialog resolves with when saved. */
export interface CategoryMoveDialogResult {
  input: CategoryInput;
}

/**
 * Move dialog (issue #29): reparents a category — the whole subtree
 * follows by construction (the backend's levels recompute and the
 * references key on the category id, never on the path). The parent
 * picker reuses the edit dialog's cycle exclusion
 * (`collectDescendantIds`): the subtree can never be offered as its
 * own parent. The result echoes **every** `CategoryInput` field —
 * the backend's UPDATE rewrites the whole row (the #31 trap), so a
 * partial body would silently clear `tax`/`group_id`.
 */
@Component({
  selector: 'app-category-move-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    MatButton,
    ReactiveFormsModule,
    MatFormField,
    MatLabel,
    MatSelect,
    MatOption,
    XMoneyIconComponent,
  ],
  templateUrl: './category-move-dialog.component.html',
  styles: [
    `
      .move-form {
        display: grid;
        gap: var(--xmoney-space-3, 12px);
        padding-block-end: var(--xmoney-space-2, 8px);
      }

      .move-name {
        margin: 0;
        font-weight: 600;
      }

      .move-hint {
        margin: 0;
        font-size: 0.85em;
        opacity: 0.8;
      }
    `,
  ],
})
export class CategoryMoveDialogComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly data = inject<CategoryMoveDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<CategoryMoveDialogComponent>);

  /** The target parent; `null` = back to the root level. */
  protected readonly parentId = new FormControl<number | null>(this.data.category.parent_id);

  /**
   * The parent options: everything except the moved category and its
   * descendants — a cycle can never be selected, so the backend's
   * cycle guard stays a safety net rather than the primary UX (the
   * edit dialog's rule, reused).
   */
  protected readonly parentOptions = computed(() => {
    const editing = this.data.category;
    const excluded = new Set<number>([
      editing.id,
      ...collectDescendantIds(this.data.categories, editing.id),
    ]);
    return this.data.categories.filter((c) => !excluded.has(c.id));
  });

  /** Indentation mirroring the tree level inside the picker. */
  protected indentFor(category: OwnedCategory): string {
    return '  '.repeat(Math.max(category.level ?? 0, 0)) + ' · ';
  }

  protected save(): void {
    this.dialogRef.close({
      input: {
        name: this.data.category.name,
        parent_id: this.parentId.value,
        tax: this.data.category.tax,
        group_id: this.data.category.group_id,
      } satisfies CategoryInput,
    } satisfies CategoryMoveDialogResult);
  }

  protected cancel(): void {
    this.dialogRef.close();
  }
}