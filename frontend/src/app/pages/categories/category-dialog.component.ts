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
import { MatOption, MatSelect } from '@angular/material/select';

import { CategoryInput, OwnedCategory, OwnedGroup } from '../../core/models';
import { SettingsService } from '../../core/settings.service';
import { XMoneyIconComponent } from '../../ui/xmoney-icon.component';

/** Inputs handed to the dialog when it opens. */
export interface CategoryDialogData {
  /** The category being edited, or `null` when creating. */
  category: OwnedCategory | null;
  /** Every owned category — the parent picker offers them all. */
  categories: OwnedCategory[];
  /** Every owned group (issue #28) — the group picker offers them all. */
  groups: OwnedGroup[];
}

/** What the dialog resolves with when saved. */
export interface CategoryDialogResult {
  input: CategoryInput;
}

/**
 * Collects the ids of every descendant of `id` (a category may not
 * become its own parent — the backend also guards, but the picker must
 * not offer the loop in the first place).
 */
export function collectDescendantIds(
  categories: readonly OwnedCategory[],
  id: number,
): number[] {
  const childrenOf = new Map<number, number[]>();
  for (const c of categories) {
    if (c.parent_id === null) continue;
    const list = childrenOf.get(c.parent_id) ?? [];
    list.push(c.id);
    childrenOf.set(c.parent_id, list);
  }
  const ids: number[] = [];
  const walk = (parent: number): void => {
    for (const child of childrenOf.get(parent) ?? []) {
      ids.push(child);
      walk(child);
    }
  };
  walk(id);
  return ids;
}

/**
 * Create/edit dialog for a category (Task 008). Name is required and
 * trimmed; the parent picker excludes the edited category and its own
 * subtree (no cycles offered); `tax` mirrors XMoney's `CAT.fTaxed`.
 */
@Component({
  selector: 'app-category-dialog',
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
    MatSelect,
    MatOption,
    XMoneyIconComponent,
  ],
  templateUrl: './category-dialog.component.html',
  styles: [
    `
      .category-form {
        display: grid;
        gap: var(--xmoney-space-3, 12px);
        padding-block-end: var(--xmoney-space-2, 8px);
      }
    `,
  ],
})
export class CategoryDialogComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly data = inject<CategoryDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<CategoryDialogComponent>);

  protected readonly title = computed(() =>
    this.data.category
      ? this.settings.t('categories.dialog.editTitle')
      : this.settings.t('categories.dialog.newTitle'),
  );

  protected readonly name = new FormControl<string>(this.data.category?.name ?? '', {
    nonNullable: true,
    validators: [Validators.required],
  });

  protected readonly parentId = new FormControl<number | null>(
    this.data.category?.parent_id ?? null,
  );

  protected readonly tax = new FormControl<boolean>(this.data.category?.tax ?? false, {
    nonNullable: true,
  });

  /** The assigned group (issue #28); `null` = unassigned. */
  protected readonly groupId = new FormControl<number | null>(
    this.data.category?.group_id ?? null,
  );

  /**
   * The parent options: everything except the edited category and its
   * descendants — a cycle can never be selected, so the backend's
   * cycle guard stays a safety net rather than the primary UX.
   */
  protected readonly parentOptions = computed(() => {
    const editing = this.data.category;
    if (editing === null) return this.data.categories;
    const excluded = new Set<number>([
      editing.id,
      ...collectDescendantIds(this.data.categories, editing.id),
    ]);
    return this.data.categories.filter((c) => !excluded.has(c.id));
  });

  /** Indentation mirroring the tree level inside the picker. */
  protected indentFor(category: OwnedCategory): string {
    return ' '.repeat(Math.max(category.level ?? 0, 0)) + ' · ';
  }

  protected save(): void {
    if (this.name.invalid) {
      this.name.markAsTouched();
      return;
    }
    const input: CategoryInput = {
      name: this.name.value.trim(),
      parent_id: this.parentId.value,
      tax: this.tax.value,
      group_id: this.groupId.value,
    };
    this.dialogRef.close({ input } satisfies CategoryDialogResult);
  }

  protected cancel(): void {
    this.dialogRef.close();
  }
}