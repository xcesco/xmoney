import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { HttpErrorResponse } from '@angular/common/http';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatCard, MatCardContent } from '@angular/material/card';
import { MatCheckbox } from '@angular/material/checkbox';
import { MatError, MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatOption, MatSelect } from '@angular/material/select';
import { MatTooltip } from '@angular/material/tooltip';
import { forkJoin } from 'rxjs';

import { ApiService } from '../../core/api.service';
import { TranslationKey } from '../../core/i18n';
import {
  OwnedCategory,
  OwnedClassification,
  OwnedClassificationItem,
  OwnedGroup,
  OwnedPayee,
  SicMapping,
} from '../../core/models';
import { SettingsService } from '../../core/settings.service';
import { UiPreferencesService } from '../../core/ui-preferences.service';
import { ConfirmService } from '../../ui/confirm.service';
import { XMoneyIconComponent } from '../../ui/xmoney-icon.component';
import { BadgeComponent } from '../../ui/badge.component';
import { EmptyStateComponent } from '../../ui/empty-state.component';
import {
  CategoryDialogComponent,
  CategoryDialogData,
  CategoryDialogResult,
} from './category-dialog.component';
import {
  ClassificationDialogComponent,
  ClassificationDialogData,
  ClassificationDialogResult,
} from './classification-dialog.component';
import {
  ClassificationItemDialogComponent,
  ClassificationItemDialogData,
  ClassificationItemDialogResult,
} from './classification-item-dialog.component';
import {
  GroupDialogComponent,
  GroupDialogData,
  GroupDialogResult,
} from './group-dialog.component';
import {
  PayeeDialogComponent,
  PayeeDialogData,
  PayeeDialogResult,
} from './payee-dialog.component';

/** The group filter: every group, the unassigned bucket, or one group. */
export type GroupFilter = 'all' | 'none' | number;

/**
 * The tax review filter (issue #31): every category, the marked-only
 * or the unmarked-only bucket.
 */
export type TaxFilter = 'all' | 'marked' | 'unmarked';

/** A node of the category tree (pure view model — tested directly). */
export interface CategoryNode {
  category: OwnedCategory;
  children: CategoryNode[];
}

/** One visible table row of the category tree. */
export interface CategoryRow {
  category: OwnedCategory;
  /** 0 = top level; children are indented by this depth. */
  depth: number;
  /** Direct children — drives the chevron and the child badge. */
  childCount: number;
}

/**
 * Builds the category tree from the flat API list. A row whose
 * `parent_id` points at a category outside the list becomes a root
 * (defensive: the API never returns one, but the tree must not lose it).
 */
export function buildCategoryTree(
  categories: readonly OwnedCategory[],
): CategoryNode[] {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const childrenOf = new Map<number, OwnedCategory[]>();
  const roots: OwnedCategory[] = [];
  for (const c of categories) {
    if (c.parent_id !== null && byId.has(c.parent_id)) {
      const list = childrenOf.get(c.parent_id) ?? [];
      list.push(c);
      childrenOf.set(c.parent_id, list);
    } else {
      roots.push(c);
    }
  }
  const build = (category: OwnedCategory): CategoryNode => ({
    category,
    children: (childrenOf.get(category.id) ?? []).map(build),
  });
  return roots.map(build);
}

/**
 * Depth-first flattening: a node's children appear only while its id
 * is in `expanded` (roots are always visible). The API orders by
 * name, so sibling order is preserved as-is.
 */
export function flattenCategoryTree(
  nodes: readonly CategoryNode[],
  expanded: ReadonlySet<number>,
): CategoryRow[] {
  const rows: CategoryRow[] = [];
  const walk = (node: CategoryNode, depth: number): void => {
    rows.push({
      category: node.category,
      depth,
      childCount: node.children.length,
    });
    if (!expanded.has(node.category.id)) return;
    for (const child of node.children) walk(child, depth + 1);
  };
  for (const node of nodes) walk(node, 0);
  return rows;
}

/** Every id that has at least one child (the expand/collapse-all set). */
export function expandableIds(nodes: readonly CategoryNode[]): number[] {
  const ids: number[] = [];
  const walk = (node: CategoryNode): void => {
    if (node.children.length > 0) ids.push(node.category.id);
    for (const child of node.children) walk(child);
  };
  for (const node of nodes) walk(node);
  return ids;
}

/**
 * Categories & payees page (Task 008): the owned category hierarchy
 * (expand/collapse tree, tax flag, provenance badges), the payee list
 * (with the persisted show-hidden filter, ADR-017) and the read-only
 * SIC mapping table. Deletes go through the generic confirmation
 * dialog (D11) and surface the backend's `in_use` conflict (409) when
 * the row is still referenced.
 */
@Component({
  selector: 'app-categories',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    BadgeComponent,
    EmptyStateComponent,
    MatButton,
    MatCard,
    MatCardContent,
    MatCheckbox,
    MatFormField,
    MatIconButton,
    MatInput,
    MatLabel,
    MatOption,
    MatProgressSpinner,
    MatSelect,
    MatTooltip,
    XMoneyIconComponent,
  ],
  templateUrl: './categories.component.html',
  styleUrl: './categories.component.scss',
})
export class CategoriesComponent {
  protected readonly settings = inject(SettingsService);
  private readonly dialog = inject(MatDialog);
  private readonly snackbar = inject(MatSnackBar);
  private readonly confirmService = inject(ConfirmService);
  private readonly api = inject(ApiService);
  // Captured once: `load()` also runs from subscribe callbacks, where no
  // injection context exists (NG0203 with the bare `takeUntilDestroyed()`).
  private readonly destroyRef = inject(DestroyRef);

  protected readonly categories = signal<OwnedCategory[]>([]);
  protected readonly groups = signal<OwnedGroup[]>([]);
  protected readonly classifications = signal<OwnedClassification[]>([]);
  protected readonly classificationItems = signal<OwnedClassificationItem[]>([]);
  protected readonly payees = signal<OwnedPayee[]>([]);
  protected readonly sicMappings = signal<SicMapping[]>([]);
  protected readonly loading = signal(true);
  protected readonly errorMessage = signal<string | null>(null);
  protected readonly search = signal('');

  /**
   * The group filter (issue #28): `'all'` (default), `'none'` (the
   * unassigned bucket) or a group id. Ephemeral — a view preference,
   * not a persisted one.
   */
  protected readonly groupFilter = signal<GroupFilter>('all');

  /** Ids of the expanded parent nodes (ephemeral — not persisted). */
  protected readonly expanded = signal<ReadonlySet<number>>(new Set());

  /** Persisted across sessions (ADR-017); the search box stays ephemeral. */
  protected readonly showHiddenPayees = inject(UiPreferencesService).persistedSignal<boolean>(
    'categories.showHiddenPayees',
    false,
  );

  /**
   * The categories surviving the group filter. A category whose parent
   * is filtered out still keeps its tree context: `buildCategoryTree`'s
   * orphan rule promotes it to a root.
   */
  protected readonly filteredCategories = computed(() => {
    const filter = this.groupFilter();
    if (filter === 'all') return this.categories();
    return this.categories().filter((category) =>
      filter === 'none' ? category.group_id === null : category.group_id === filter,
    );
  });

  /** The tree, rebuilt whenever the category list or filter changes. */
  protected readonly tree = computed(() => buildCategoryTree(this.filteredCategories()));

  /** Rows of the tree when no filter is active. */
  protected readonly treeRows = computed(() =>
    flattenCategoryTree(this.tree(), this.expanded()),
  );

  /** Flat search results: every category whose name matches. */
  protected readonly searchRows = computed<CategoryRow[]>(() => {
    const needle = this.search().trim().toLowerCase();
    const visible = this.filteredCategories();
    return visible
      .filter((category) => category.name.toLowerCase().includes(needle))
      .map((category) => ({
        category,
        depth: 0,
        childCount: visible.filter((c) => c.parent_id === category.id).length,
      }));
  });

  /** Which list to render: tree when unfiltered, flat results otherwise. */
  protected readonly rows = computed(() =>
    this.search().trim().length === 0 ? this.treeRows() : this.searchRows(),
  );

  /**
   * The tax review filter (issue #31). Ephemeral — a review
   * convenience, like the group filter (not persisted).
   */
  protected readonly taxFilter = signal<TaxFilter>('all');

  /** How many categories carry the tax flag (the section's badge). */
  protected readonly markedCount = computed(
    () => this.categories().filter((category) => category.tax).length,
  );

  /**
   * The tax review list (issue #31): every category surviving the tax
   * filter, narrowed by the page search. The API orders the flat list
   * by name (`CATEGORIES_SELECT`), so no sort of its own. The tax
   * axis is independent of the group filter (the acceptance's
   * «separate from Raggruppamento»).
   */
  protected readonly taxRows = computed(() => {
    const needle = this.search().trim().toLowerCase();
    const filter = this.taxFilter();
    return this.categories().filter((category) => {
      if (filter === 'marked' && !category.tax) return false;
      if (filter === 'unmarked' && category.tax) return false;
      if (needle.length === 0) return true;
      return category.name.toLowerCase().includes(needle);
    });
  });

  /**
   * The classification panels (issue #30): one per dimension, in the
   * API's order (slot-ordered, then name). The item list stays flat
   * and indented by `level` — the API orders items by name, so the
   * tree context is purely visual.
   */
  protected readonly classificationPanels = computed(() =>
    this.classifications().map((classification) => ({
      classification,
      items: this.classificationItems().filter(
        (item) => item.classification_id === classification.id,
      ),
    })),
  );

  /** Payees: search filter + the persisted show-hidden toggle. */
  protected readonly visiblePayees = computed(() => {
    const needle = this.search().trim().toLowerCase();
    return this.payees().filter((payee) => {
      if (this.showHiddenPayees() === false && payee.hidden) return false;
      if (needle.length === 0) return true;
      return payee.name.toLowerCase().includes(needle);
    });
  });

  constructor() {
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.errorMessage.set(null);
    forkJoin({
      categories: this.api.ownedCategories(),
      groups: this.api.ownedGroups(),
      classifications: this.api.ownedClassifications(),
      classificationItems: this.api.ownedClassificationItems(),
      payees: this.api.ownedPayees(),
      sicMappings: this.api.ownedSicMappings(),
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ categories, groups, classifications, classificationItems, payees, sicMappings }) => {
          this.categories.set(categories);
          this.groups.set(groups);
          this.classifications.set(classifications);
          this.classificationItems.set(classificationItems);
          this.payees.set(payees);
          this.sicMappings.set(sicMappings);
          this.loading.set(false);
        },
        error: (err: unknown) => {
          this.errorMessage.set(err instanceof Error ? err.message : String(err));
          this.loading.set(false);
        },
      });
  }

  /** The ids that could be expanded (any node with children). */
  protected expandable(): number[] {
    return expandableIds(this.tree());
  }

  protected toggle(id: number): void {
    const next = new Set(this.expanded());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.expanded.set(next);
  }

  protected expandAll(): void {
    this.expanded.set(new Set(this.expandable()));
  }

  protected collapseAll(): void {
    this.expanded.set(new Set());
  }

  /** The group name shown in the Raggruppamento column (`—` = none). */
  protected groupLabelFor(category: OwnedCategory): string {
    const group = this.groups().find((g) => g.id === category.group_id);
    return group?.name ?? '—';
  }

  /**
   * The parent name shown before a child's name in the tax review
   * list (`null` = root or a dangling parent — no breadcrumb).
   */
  protected parentNameFor(category: OwnedCategory): string | null {
    if (category.parent_id === null) return null;
    return this.categories().find((c) => c.id === category.parent_id)?.name ?? null;
  }

  /** Opens the group create/edit dialog (issue #28). */
  protected openGroupDialog(group: OwnedGroup | null): void {
    const data: GroupDialogData = { group };
    const ref = this.dialog.open(GroupDialogComponent, {
      width: 'min(420px, 92vw)',
      data,
    });
    ref
      .afterClosed()
      .subscribe((result: GroupDialogResult | undefined) => {
        if (!result) return;
        const doneKey: TranslationKey = group
          ? 'categories.groups.updated'
          : 'categories.groups.created';
        const request = group
          ? this.api.updateOwnedGroup(group.id, result.input)
          : this.api.createOwnedGroup(result.input);
        request.subscribe({
          next: () => {
            this.notify(this.settings.t(doneKey));
            this.load();
          },
          error: (err: unknown) =>
            this.notify(
              err instanceof HttpErrorResponse && err.status === 409
                ? this.settings.t('categories.groups.inUse')
                : this.settings.t('categories.groups.actionFailed'),
            ),
        });
      });
  }

  /**
   * Deletes a group (D11 confirmation). The backend unassigns its
   * categories — the confirmation message says so.
   */
  protected deleteGroup(group: OwnedGroup): void {
    this.confirmService
      .confirm({
        title: this.settings.t('categories.groups.deleteConfirm.title'),
        message: this.settings.t('categories.groups.deleteConfirm.message', {
          name: group.name,
        }),
        icon: 'delete',
        tone: 'warning',
        confirmLabel: this.settings.t('categories.groups.delete'),
      })
      .subscribe((confirmed) => {
        if (!confirmed) return;
        this.api.deleteOwnedGroup(group.id).subscribe({
          next: () => {
            this.notify(this.settings.t('categories.groups.deleted'));
            this.load();
          },
          error: () => this.notify(this.settings.t('categories.groups.actionFailed')),
        });
      });
  }

  /** Opens the classification dimension create/edit dialog (issue #30). */
  protected openClassificationDialog(classification: OwnedClassification | null): void {
    const data: ClassificationDialogData = { classification };
    const ref = this.dialog.open(ClassificationDialogComponent, {
      width: 'min(420px, 92vw)',
      data,
    });
    ref
      .afterClosed()
      .subscribe((result: ClassificationDialogResult | undefined) => {
        if (!result) return;
        const doneKey: TranslationKey = classification
          ? 'categories.classifications.updated'
          : 'categories.classifications.created';
        const request = classification
          ? this.api.updateOwnedClassification(classification.id, result.input)
          : this.api.createOwnedClassification(result.input);
        request.subscribe({
          next: () => {
            this.notify(this.settings.t(doneKey));
            this.load();
          },
          error: (err: unknown) =>
            this.notify(
              err instanceof HttpErrorResponse && err.status === 409
                ? this.settings.t('categories.classifications.inUse')
                : this.settings.t('categories.classifications.actionFailed'),
            ),
        });
      });
  }

  /** Deletes a dimension (D11); 409 while items still exist. */
  protected deleteClassification(classification: OwnedClassification): void {
    this.confirmService
      .confirm({
        title: this.settings.t('categories.classifications.deleteConfirm.title'),
        message: this.settings.t('categories.classifications.deleteConfirm.message', {
          name: classification.name,
        }),
        icon: 'delete',
        tone: 'warning',
        confirmLabel: this.settings.t('categories.classifications.delete'),
      })
      .subscribe((confirmed) => {
        if (!confirmed) return;
        this.api.deleteOwnedClassification(classification.id).subscribe({
          next: () => {
            this.notify(this.settings.t('categories.classifications.deleted'));
            this.load();
          },
          error: (err: unknown) =>
            this.notify(
              err instanceof HttpErrorResponse && err.status === 409
                ? this.settings.t('categories.classifications.inUse')
                : this.settings.t('categories.classifications.actionFailed'),
            ),
        });
      });
  }

  /** Opens the classification item create/edit dialog. */
  protected openItemDialog(item: OwnedClassificationItem | null): void {
    const data: ClassificationItemDialogData = {
      item,
      classifications: this.classifications(),
      items: this.classificationItems(),
    };
    const ref = this.dialog.open(ClassificationItemDialogComponent, {
      width: 'min(480px, 92vw)',
      data,
    });
    ref
      .afterClosed()
      .subscribe((result: ClassificationItemDialogResult | undefined) => {
        if (!result) return;
        const doneKey: TranslationKey = item
          ? 'categories.classifications.item.updated'
          : 'categories.classifications.item.created';
        const request = item
          ? this.api.updateOwnedClassificationItem(item.id, result.input)
          : this.api.createOwnedClassificationItem(result.input);
        request.subscribe({
          next: () => {
            this.notify(this.settings.t(doneKey));
            this.load();
          },
          error: (err: unknown) =>
            this.notify(
              err instanceof HttpErrorResponse && err.status === 409
                ? this.settings.t('categories.classifications.item.inUse')
                : this.settings.t('categories.classifications.item.actionFailed'),
            ),
        });
      });
  }

  /**
   * Deletes an item (D11): the backend unassigns the transactions and
   * promotes the children to roots — the confirmation says so, and a
   * delete never conflicts.
   */
  protected deleteItem(item: OwnedClassificationItem): void {
    this.confirmService
      .confirm({
        title: this.settings.t('categories.classifications.item.deleteConfirm.title'),
        message: this.settings.t('categories.classifications.item.deleteConfirm.message', {
          name: item.name,
        }),
        icon: 'delete',
        tone: 'warning',
        confirmLabel: this.settings.t('categories.classifications.item.delete'),
      })
      .subscribe((confirmed) => {
        if (!confirmed) return;
        this.api.deleteOwnedClassificationItem(item.id).subscribe({
          next: () => {
            this.notify(this.settings.t('categories.classifications.item.deleted'));
            this.load();
          },
          error: () => this.notify(this.settings.t('categories.classifications.item.actionFailed')),
        });
      });
  }

  /** Opens the create/edit dialog; the result drives create-or-update. */
  protected openCategoryDialog(category: OwnedCategory | null): void {
    const data: CategoryDialogData = {
      category,
      categories: this.categories(),
      groups: this.groups(),
    };
    const ref = this.dialog.open(CategoryDialogComponent, {
      width: 'min(480px, 92vw)',
      data,
    });
    ref
      .afterClosed()
      .subscribe((result: CategoryDialogResult | undefined) => {
        if (!result) return;
        const doneKey: TranslationKey = category ? 'categories.updated' : 'categories.created';
        const request = category
          ? this.api.updateOwnedCategory(category.id, result.input)
          : this.api.createOwnedCategory(result.input);
        request.subscribe({
          next: () => {
            this.notify(this.settings.t(doneKey));
            this.load();
          },
          error: () => this.notify(this.settings.t('categories.actionFailed')),
        });
      });
  }

  /** Deletes a category (D11 confirmation; 409 = still in use). */
  protected deleteCategory(category: OwnedCategory): void {
    this.confirmService
      .confirm({
        title: this.settings.t('categories.deleteConfirm.title'),
        message: this.settings.t('categories.deleteConfirm.message', { name: category.name }),
        icon: 'delete',
        tone: 'warning',
        confirmLabel: this.settings.t('categories.delete'),
      })
      .subscribe((confirmed) => {
        if (!confirmed) return;
        this.api.deleteOwnedCategory(category.id).subscribe({
          next: () => {
            this.notify(this.settings.t('categories.deleted'));
            this.load();
          },
          error: (err: unknown) =>
            this.notify(
              err instanceof HttpErrorResponse && err.status === 409
                ? this.settings.t('categories.inUse')
                : this.settings.t('categories.actionFailed'),
            ),
        });
      });
  }

  /**
   * Flips a category's tax flag without opening the edit dialog
   * (issue #31): the D11 confirmation first, then the full
   * `CategoryInput`. `group_id` is echoed on purpose — the backend's
   * UPDATE rewrites **every** column of the input, so omitting it
   * (its serde default) would silently clear the assignment. The
   * flag never propagates to children (the UPDATE is per-row), and
   * the confirmation message says so.
   */
  protected toggleTax(category: OwnedCategory): void {
    const marking = !category.tax;
    const titleKey: TranslationKey = marking
      ? 'categories.tax.confirmMark.title'
      : 'categories.tax.confirmUnmark.title';
    const messageKey: TranslationKey = marking
      ? 'categories.tax.confirmMark.message'
      : 'categories.tax.confirmUnmark.message';
    this.confirmService
      .confirm({
        title: this.settings.t(titleKey),
        message: this.settings.t(messageKey, { name: category.name }),
        icon: 'receipt_long',
        tone: marking ? 'positive' : 'neutral',
      })
      .subscribe((confirmed) => {
        if (!confirmed) return;
        this.api
          .updateOwnedCategory(category.id, {
            name: category.name,
            parent_id: category.parent_id,
            tax: marking,
            group_id: category.group_id,
          })
          .subscribe({
            next: () => {
              this.notify(this.settings.t('categories.updated'));
              this.load();
            },
            error: () => this.notify(this.settings.t('categories.actionFailed')),
          });
      });
  }

  /** Opens the payee create/edit dialog. */
  protected openPayeeDialog(payee: OwnedPayee | null): void {
    const data: PayeeDialogData = { payee };
    const ref = this.dialog.open(PayeeDialogComponent, {
      width: 'min(420px, 92vw)',
      data,
    });
    ref
      .afterClosed()
      .subscribe((result: PayeeDialogResult | undefined) => {
        if (!result) return;
        const doneKey: TranslationKey = payee
          ? 'categories.payees.updated'
          : 'categories.payees.created';
        const request = payee
          ? this.api.updateOwnedPayee(payee.id, result.input)
          : this.api.createOwnedPayee(result.input);
        request.subscribe({
          next: () => {
            this.notify(this.settings.t(doneKey));
            this.load();
          },
          error: () => this.notify(this.settings.t('categories.payees.actionFailed')),
        });
      });
  }

  /** Deletes a payee (D11 confirmation; 409 = used by transactions). */
  protected deletePayee(payee: OwnedPayee): void {
    this.confirmService
      .confirm({
        title: this.settings.t('categories.payees.deleteConfirm.title'),
        message: this.settings.t('categories.payees.deleteConfirm.message', {
          name: payee.name,
        }),
        icon: 'delete',
        tone: 'warning',
        confirmLabel: this.settings.t('categories.payees.delete'),
      })
      .subscribe((confirmed) => {
        if (!confirmed) return;
        this.api.deleteOwnedPayee(payee.id).subscribe({
          next: () => {
            this.notify(this.settings.t('categories.payees.deleted'));
            this.load();
          },
          error: (err: unknown) =>
            this.notify(
              err instanceof HttpErrorResponse && err.status === 409
                ? this.settings.t('categories.payees.inUse')
                : this.settings.t('categories.payees.actionFailed'),
            ),
        });
      });
  }

  private notify(message: string): void {
    this.snackbar.open(message, this.settings.t('common.ok'), {
      duration: 4000,
      panelClass: 'xm-snackbar',
    });
  }
}