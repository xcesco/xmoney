import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatCard, MatCardContent } from '@angular/material/card';
import { MatFormField, MatLabel } from '@angular/material/form-field';
import { MatOption, MatSelect } from '@angular/material/select';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatTooltip } from '@angular/material/tooltip';
import { forkJoin } from 'rxjs';

import { ApiService } from '../../core/api.service';
import { TranslationKey } from '../../core/i18n';
import { BudgetVariance, OwnedBudget, OwnedBudgetItem, OwnedCategory } from '../../core/models';
import { SettingsService } from '../../core/settings.service';
import { ConfirmService } from '../../ui/confirm.service';
import { BadgeComponent } from '../../ui/badge.component';
import { EmptyStateComponent } from '../../ui/empty-state.component';
import { AmountComponent } from '../../ui/amount.component';
import { XMoneyIconComponent } from '../../ui/xmoney-icon.component';
import { BudgetDialogComponent, BudgetDialogData, BudgetDialogResult } from './budget-dialog.component';
import {
  BudgetItemDialogComponent,
  BudgetItemDialogData,
  BudgetItemDialogResult,
} from './budget-item-dialog.component';

/**
 * Budgets page (Task 011 / BUD-001): the budget selector, the budget
 * and its plan lines (create/edit/delete through the D11 confirm) and
 * the plan-vs-actual report — planned, actual and variance per line
 * plus the totals. Money's sign convention: actuals stay negative, so
 * a **positive variance means within budget**. A budget without a
 * closed period reports the plan alone (no comparison).
 */
@Component({
  selector: 'app-budget',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AmountComponent,
    BadgeComponent,
    EmptyStateComponent,
    MatButton,
    MatCard,
    MatCardContent,
    MatFormField,
    MatIconButton,
    MatLabel,
    MatOption,
    MatProgressSpinner,
    MatSelect,
    MatTooltip,
    XMoneyIconComponent,
  ],
  templateUrl: './budget.component.html',
  styleUrl: './budget.component.scss',
})
export class BudgetComponent {
  protected readonly settings = inject(SettingsService);
  private readonly api = inject(ApiService);
  private readonly dialog = inject(MatDialog);
  private readonly snackbar = inject(MatSnackBar);
  private readonly confirmService = inject(ConfirmService);
  // Captured once: `load()` also runs from subscribe callbacks, where
  // no injection context exists (NG0203 with the bare takeUntilDestroyed).
  private readonly destroyRef = inject(DestroyRef);

  protected readonly budgets = signal<OwnedBudget[]>([]);
  protected readonly categories = signal<OwnedCategory[]>([]);
  protected readonly variance = signal<BudgetVariance | null>(null);
  protected readonly loading = signal(true);
  protected readonly errorMessage = signal<string | null>(null);

  /** The selected budget's owned handle; `null` = none selected. */
  protected readonly selectedId = signal<number | null>(null);

  /** The selected budget row (for its name/period header). */
  protected readonly selected = computed(
    () => this.budgets().find((budget) => budget.id === this.selectedId()) ?? null,
  );

  /** The selected budget's lines merged with their variance figures
   * (the plan amounts live on the line, the comparison on the report —
   * joined by the line's owned handle). */
  protected readonly rows = computed(() => {
    const budget = this.selected();
    const report = this.variance();
    return (budget?.items ?? []).map((item) => ({
      item,
      variance: report?.items.find((line) => line.item_id === item.id) ?? null,
    }));
  });

  /** Variance line label: the category name, or the no-category label. */
  protected lineLabel(categoryName: string | null): string {
    return categoryName ?? this.settings.t('budget.noCategory');
  }

  /** The budget's display name — the fallback when the source name is
   * uninterpretable (control characters) or absent. */
  protected budgetLabel(budget: OwnedBudget): string {
    if (budget.name !== null && budget.name.length > 0) return budget.name;
    return this.settings.t('budget.fallbackName', { n: budget.id.toString() });
  }

  /** The period note under the variance table. */
  protected periodNote(): string | null {
    const months = this.variance()?.months;
    return months !== null && months !== undefined
      ? this.settings.t('budget.periodNote', { months: months.toString() })
      : this.settings.t('budget.noPeriod');
  }

  constructor() {
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.errorMessage.set(null);
    forkJoin({
      budgets: this.api.ownedBudgets(),
      categories: this.api.ownedCategories(),
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ budgets, categories }) => {
          this.budgets.set(budgets);
          this.categories.set(categories);
          // Keep the selection when it survived; otherwise fall back
          // to the first budget (and to none when the list is empty).
          const current = this.selectedId();
          if (current === null || !budgets.some((budget) => budget.id === current)) {
            this.selectedId.set(budgets.length > 0 ? budgets[0].id : null);
          }
          this.loading.set(false);
          this.loadVariance();
        },
        error: (err: unknown) => {
          this.errorMessage.set(err instanceof Error ? err.message : String(err));
          this.loading.set(false);
        },
      });
  }

  private loadVariance(): void {
    const id = this.selectedId();
    if (id === null) {
      this.variance.set(null);
      return;
    }
    this.api
      .ownedBudgetVariance(id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (report) => this.variance.set(report),
        error: () => this.variance.set(null),
      });
  }

  protected selectBudget(id: number): void {
    this.selectedId.set(id);
    this.loadVariance();
  }

  // -- Budget -----------------------------------------------------------------

  protected openBudgetDialog(budget: OwnedBudget | null): void {
    const data: BudgetDialogData = { budget };
    const ref = this.dialog.open(BudgetDialogComponent, {
      width: 'min(440px, 92vw)',
      data,
    });
    ref
      .afterClosed()
      .subscribe((result: BudgetDialogResult | undefined) => {
        if (!result) return;
        const doneKey: TranslationKey = budget ? 'budget.updated' : 'budget.created';
        const request = budget
          ? this.api.updateOwnedBudget(budget.id, result.input)
          : this.api.createOwnedBudget(result.input);
        request.subscribe({
          next: () => {
            this.notify(this.settings.t(doneKey));
            this.load();
          },
          error: () => this.notify(this.settings.t('budget.actionFailed')),
        });
      });
  }

  protected deleteBudget(): void {
    const budget = this.selected();
    if (budget === null) return;
    this.confirmService
      .confirm({
        title: this.settings.t('budget.deleteConfirm.title'),
        message: this.settings.t('budget.deleteConfirm.message', { name: this.budgetLabel(budget) }),
        icon: 'delete',
        tone: 'warning',
        confirmLabel: this.settings.t('budget.delete'),
      })
      .subscribe((confirmed) => {
        if (!confirmed) return;
        this.api.deleteOwnedBudget(budget.id).subscribe({
          next: () => {
            this.notify(this.settings.t('budget.deleted'));
            // Drop the selection so `load()` picks the next budget.
            this.selectedId.set(null);
            this.load();
          },
          error: () => this.notify(this.settings.t('budget.actionFailed')),
        });
      });
  }

  // -- Lines ------------------------------------------------------------------

  protected openItemDialog(item: OwnedBudgetItem | null): void {
    const budgetId = this.selectedId();
    if (budgetId === null) return;
    const data: BudgetItemDialogData = {
      item,
      budgetId,
      categories: this.categories(),
    };
    const ref = this.dialog.open(BudgetItemDialogComponent, {
      width: 'min(440px, 92vw)',
      data,
    });
    ref
      .afterClosed()
      .subscribe((result: BudgetItemDialogResult | undefined) => {
        if (!result) return;
        const doneKey: TranslationKey = item ? 'budget.itemUpdated' : 'budget.itemCreated';
        const request = item
          ? this.api.updateOwnedBudgetItem(item.id, result.input)
          : this.api.createOwnedBudgetItem(result.input);
        request.subscribe({
          next: () => {
            this.notify(this.settings.t(doneKey));
            this.load();
          },
          error: (err: unknown) =>
            this.notify(
              err instanceof HttpErrorResponse && err.status === 400
                ? this.settings.t('budget.dialog.monthlyError')
                : this.settings.t('budget.actionFailed'),
            ),
        });
      });
  }

  protected deleteItem(item: OwnedBudgetItem): void {
    this.confirmService
      .confirm({
        title: this.settings.t('budget.itemDeleteConfirm.title'),
        message: this.settings.t('budget.itemDeleteConfirm.message', {
          name: this.lineLabel(item.category_name),
        }),
        icon: 'delete',
        tone: 'warning',
        confirmLabel: this.settings.t('budget.itemDelete'),
      })
      .subscribe((confirmed) => {
        if (!confirmed) return;
        this.api.deleteOwnedBudgetItem(item.id).subscribe({
          next: () => {
            this.notify(this.settings.t('budget.itemDeleted'));
            this.load();
          },
          error: () => this.notify(this.settings.t('budget.actionFailed')),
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