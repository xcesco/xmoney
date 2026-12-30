import {
  ChangeDetectionStrategy,
  Component,
  input,
  inject,
  output,
} from '@angular/core';

import { SettingsService } from '../../core/settings.service';
import { BudgetVariance, BudgetVarianceItem, OwnedBudgetItem } from '../../core/models';
import { AmountComponent } from '../../ui/amount.component';
import { BadgeComponent } from '../../ui/badge.component';
import { MatIconButton } from '@angular/material/button';
import { MatTooltip } from '@angular/material/tooltip';

/** One plan line merged with its variance figures — the shared
 * component's input contract (the page joins the budget's lines with
 * the variance report by the line's owned handle). */
export interface BudgetVarianceRow {
  readonly item: OwnedBudgetItem;
  readonly variance: BudgetVarianceItem | null;
}

/**
 * The plan-vs-actual table (issue #23 extraction): planned, actual
 * and variance per line plus the totals row and the period note.
 * `BudgetComponent` renders it **interactive** (the edit/delete row
 * actions emit through `edit`/`remove`); the reports' «Scostamenti
 * dal budget» view renders it **read-only** with its own budget
 * selector — one table, two consumers (the acceptance's "reuse
 * BudgetComponent and the existing variance service"). Every
 * `data-testid` the budget spec pins is preserved here verbatim.
 */
@Component({
  selector: 'xm-budget-variance-table',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AmountComponent,
    BadgeComponent,
    MatIconButton,
    MatTooltip,
  ],
  templateUrl: './budget-variance-table.component.html',
  styleUrl: './budget-variance-table.component.scss',
})
export class BudgetVarianceTableComponent {
  protected readonly settings = inject(SettingsService);

  readonly rows = input.required<readonly BudgetVarianceRow[]>();
  readonly report = input<BudgetVariance | null>(null);
  /** `true` renders the per-row edit/delete actions (the page). */
  readonly interactive = input<boolean>(false);

  readonly edit = output<OwnedBudgetItem>();
  readonly remove = output<OwnedBudgetItem>();

  /** Variance line label: the category name, or the no-category label. */
  protected lineLabel(categoryName: string | null): string {
    return categoryName ?? this.settings.t('budget.noCategory');
  }

  /** The period note under the table: the bounded-period comparison
   * sentence, or the plan-only sentence when no bounded period exists. */
  protected periodNote(): string | null {
    const months = this.report()?.months;
    return months !== null && months !== undefined
      ? this.settings.t('budget.periodNote', { months: months.toString() })
      : this.settings.t('budget.noPeriod');
  }
}