import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';

import { SettingsService } from '../core/settings.service';
import { TranslationKey } from '../core/i18n';
import { regroup } from './format';

/** One plotted bar: `value === null` is a **gap** (nothing observed at
 * that date) — no bar is drawn, never an invented zero. A zero value
 * still renders a hairline sliver on the baseline (an absent mark
 * would read as a missing observation). */
export interface BarPoint {
  readonly date: string;
  readonly value: number | null;
  /** An optional display label (the categorical axis — the snapshot's
   * headline figures): it replaces the formatted `date` in the ticks,
   * the tooltip, the bar title and the table view. `date` stays the
   * track key and the `select` payload. */
  readonly label?: string;
}

const LOCALES: Readonly<Record<'it' | 'en', string>> = { it: 'it-IT', en: 'en-GB' };

// The chart viewport (SVG user units). A single series needs no
// end-labels, so the right pad is minimal; the bottom pad carries the
// date labels. The component scales to the container width and the
// aspect ratio is preserved, so mouse→data maths stays linear.
const VW = 860;
const VH = 340;
const PAD_L = 64;
const PAD_R = 16;
const PAD_T = 18;
const PAD_B = 44;
const PLOT_W = VW - PAD_L - PAD_R;
const PLOT_H = VH - PAD_T - PAD_B;

/** The 2 px surface gap between adjacent bars (dataviz mark specs)
 * and the hairline a zero-value bar gets. */
const BAR_GAP = 2;
const HAIRLINE = 1.5;

/** ISO `YYYY-MM-DD` → epoch ms (UTC; the dates are day-granular). */
function epochMs(iso: string): number {
  return Date.parse(`${iso}T00:00:00Z`);
}

/** A "nice" tick step (1/2/2.5/5 × 10^k) for `raw`. */
function niceStep(raw: number): number {
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const factor = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  return factor * mag;
}

/**
 * The generic bar chart of the design system (issue #20): one currency
 * series over a categorical/date axis, per-mark hover tooltip (mouse
 * **and** keyboard), a table-view twin and the honest empty note.
 * Bars are anchored to the zero baseline — negative values hang below
 * it (Money's sign convention keeps liabilities negative). The data
 * end (the end away from the baseline) carries a 4 px rounding; the
 * adjacent-bar gap is the 2 px surface spacer.
 *
 * Colours come from the `--xmoney-chart-*` tokens (both themes
 * validated against their own surface); text wears the text tokens.
 * A single series needs no legend — the identity is the chart itself.
 */
@Component({
  selector: 'xm-bar-chart',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [],
  template: `
    <div class="xm-chart" data-testid="xm-bar-chart">
      @if (!hasData()) {
        <p class="xm-chart__empty" data-testid="chart-empty">{{ t('charts.empty') }}</p>
      } @else {
        <div class="xm-chart__bar">
          <button
            type="button"
            class="xm-chart__toggle"
            data-testid="chart-view-toggle"
            (click)="toggleView()"
          >
            <span class="material-symbols-outlined" aria-hidden="true">
              {{ tableView() ? 'show_chart' : 'table_chart' }}
            </span>
            {{ tableView() ? t('charts.chartView') : t('charts.tableView') }}
          </button>
        </div>

        @if (tableView()) {
          <div class="xm-chart__table" data-testid="chart-table">
            <table>
              <thead>
                <tr>
                  <th scope="col">{{ t('charts.date') }}</th>
                  <th scope="col">{{ t('charts.value') }}</th>
                </tr>
              </thead>
              <tbody>
                @for (p of points(); track p.date) {
                  <tr>
                    <th scope="row">{{ pointLabel(p) }}</th>
                    <td>{{ fmt(p.value) }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        } @else {
          <div
            class="xm-chart__plot"
            tabindex="0"
            [attr.aria-label]="ariaLabel()"
            (keydown)="onKey($event)"
          >
            <svg
              class="xm-chart__svg"
              viewBox="0 0 860 340"
              data-testid="chart-svg"
              (mousemove)="onChartMove($event)"
              (mouseleave)="activeIndex.set(null)"
            >
              @for (tick of yTicks(); track tick.value) {
                <line
                  class="xm-chart__grid"
                  [attr.x1]="padLeft"
                  [attr.y1]="tick.y"
                  [attr.x2]="padLeft + plotWidth"
                  [attr.y2]="tick.y"
                />
                <text class="xm-chart__tick" [attr.x]="padLeft - 8" [attr.y]="tick.y + 4" text-anchor="end">
                  {{ fmt(tick.value) }}
                </text>
              }
              <line
                class="xm-chart__baseline"
                [attr.x1]="padLeft"
                [attr.y1]="zeroY()"
                [attr.x2]="padLeft + plotWidth"
                [attr.y2]="zeroY()"
              />
              @for (tick of xTicks(); track tick.date) {
                <text class="xm-chart__tick" [attr.x]="tick.x" y="326" text-anchor="middle">
                  {{ tick.label }}
                </text>
              }
              @for (b of bars(); track b.date) {
                <path
                  class="xm-chart__fill"
                  [attr.d]="b.d"
                  [class.xm-chart__fill--active]="activeIndex() === $index"
                  (click)="onBarClick(b.date)"
                >
                  <title>{{ b.label }}: {{ fmt(b.value) }}</title>
                </path>
              }
            </svg>
            @if (active(); as a) {
              <div
                class="xm-chart__tooltip"
                data-testid="chart-tooltip"
                [style.left.%]="tooltipLeft()"
              >
                <p class="xm-chart__tooltip-date">{{ a.label }}</p>
                <p class="xm-chart__tooltip-row">{{ fmt(a.value) }}</p>
              </div>
            }
          </div>
          @if (note(); as k) {
            <p class="xm-chart__note">{{ t(k) }}</p>
          }
        }
      }
    </div>
  `,
  styleUrl: './bar-chart.component.scss',
})
export class BarChartComponent {
  private readonly settings = inject(SettingsService);

  /** The bars to plot, in axis order. */
  readonly points = input.required<readonly BarPoint[]>();
  /** An optional series label for the aria-label. */
  readonly label = input<string>('');
  /** Currency units of every plotted value (null = plain decimals). */
  readonly currency = input<string | null>('EUR');
  /** An optional i18n note under the chart. */
  readonly note = input<TranslationKey | null>(null);

  /** Emits the clicked bar's date (the future deep-link affordance). */
  readonly select = output<string>();

  readonly tableView = signal(false);
  /** The hovered/focused point's index into [[points]], null = idle. */
  readonly activeIndex = signal<number | null>(null);

  // Exposed for the template geometry (constants are module-private).
  readonly padLeft = PAD_L;
  readonly padTop = PAD_T;
  readonly plotWidth = PLOT_W;
  readonly plotHeight = PLOT_H;

  /** Translates in the current language (tracks `settings.language`). */
  readonly t = (key: TranslationKey, params?: Record<string, string>): string =>
    this.settings.t(key, params);

  private readonly locale = computed(() => LOCALES[this.settings.language()]);

  readonly hasData = computed(() => this.points().length > 0);

  /** The y domain always contains zero — bars are anchored to the
   * baseline, and a chart that hides the baseline hides the polarity. */
  private readonly yDomain = computed<[number, number]>(() => {
    let lo = 0;
    let hi = 0;
    for (const p of this.points()) {
      if (p.value === null) continue;
      if (p.value < lo) lo = p.value;
      if (p.value > hi) hi = p.value;
    }
    if (lo === hi) return [0, 1];
    const pad = (hi - lo) * 0.08;
    return [lo - (lo < 0 ? pad : 0), hi + (hi > 0 ? pad : 0)];
  });

  private yFor(value: number): number {
    const [lo, hi] = this.yDomain();
    const frac = (value - lo) / (hi - lo);
    return PAD_T + (1 - frac) * PLOT_H;
  }

  /** The zero baseline's y (the domain always contains zero). */
  readonly zeroY = computed(() => this.yFor(0));

  /** The slot geometry: every point owns a slot of the plot width;
   * the bar itself is the slot minus the 2 px surface gap. */
  private slotWidth(): number {
    const n = this.points().length;
    return n === 0 ? PLOT_W : PLOT_W / n;
  }

  /** The rendered bars: one path per point (a null value gets an
   * empty path — the gap draws nothing). The data end (away from the
   * baseline) carries the 4 px rounding; a zero/hairline value gets
   * the minimum visible sliver on the baseline. */
  readonly bars = computed(() => {
    const points = this.points();
    const slot = this.slotWidth();
    const w = Math.max(0.75, slot - BAR_GAP);
    const yZero = this.zeroY();
    return points.map((p, i) => {
      const x = PAD_L + i * slot + (slot - w) / 2;
      const d = p.value === null ? '' : this.barPath(x, w, p.value, yZero);
      return { date: p.date, label: this.pointLabel(p), value: p.value, x, w, d };
    });
  });

  private barPath(x: number, w: number, value: number, yZero: number): string {
    const yv = this.yFor(value);
    const positive = value >= 0;
    let top = Math.min(yv, yZero);
    let bottom = Math.max(yv, yZero);
    if (bottom - top < HAIRLINE) {
      if (positive) top = yZero - HAIRLINE;
      else bottom = yZero + HAIRLINE;
    }
    const x2 = x + w;
    // The rounding radius clamps to the bar's own geometry (a hairline
    // or a sub-pixel bar stays square).
    const r = Math.min(4, w / 2, (bottom - top) / 2);
    const f = (n: number): string => n.toFixed(1);
    if (r <= 0.25) {
      return `M ${f(x)} ${f(top)} L ${f(x)} ${f(bottom)} L ${f(x2)} ${f(bottom)} L ${f(x2)} ${f(top)} Z`;
    }
    if (positive) {
      // Rounded data end (top), square at the baseline (bottom).
      return (
        `M ${f(x)} ${f(bottom)} L ${f(x)} ${f(top + r)} Q ${f(x)} ${f(top)} ${f(x + r)} ${f(top)} ` +
        `L ${f(x2 - r)} ${f(top)} Q ${f(x2)} ${f(top)} ${f(x2)} ${f(top + r)} L ${f(x2)} ${f(bottom)} Z`
      );
    }
    // Rounded data end (bottom), square at the baseline (top).
    return (
      `M ${f(x)} ${f(top)} L ${f(x)} ${f(bottom - r)} Q ${f(x)} ${f(bottom)} ${f(x + r)} ${f(bottom)} ` +
      `L ${f(x2 - r)} ${f(bottom)} Q ${f(x2)} ${f(bottom)} ${f(x2)} ${f(bottom - r)} L ${f(x2)} ${f(top)} Z`
    );
  }

  readonly yTicks = computed(() => {
    const [lo, hi] = this.yDomain();
    const step = niceStep((hi - lo) / 4);
    const start = Math.ceil(lo / step) * step;
    const ticks: { value: number; y: number }[] = [];
    for (let i = 0; i < 8; i += 1) {
      const value = start + i * step;
      if (value > hi + step * 1e-6) break;
      ticks.push({ value, y: this.yFor(value) });
    }
    return ticks;
  });

  /** Up to five evenly spread ticks (all of them when few): the
   * point's categorical label when it carries one, the formatted
   * date otherwise. */
  readonly xTicks = computed(() => {
    const points = this.points();
    if (points.length === 0) return [];
    const slot = this.slotWidth();
    const centerOf = (i: number): number => PAD_L + (i + 0.5) * slot;
    if (points.length <= 6) {
      return points.map((p, i) => ({
        date: p.date,
        label: this.pointLabel(p),
        x: centerOf(i),
      }));
    }
    const out: { date: string; label: string; x: number }[] = [];
    for (let k = 0; k < 5; k += 1) {
      const i = Math.round((k * (points.length - 1)) / 4);
      if (!out.some((o) => o.date === points[i].date)) {
        out.push({ date: points[i].date, label: this.pointLabel(points[i]), x: centerOf(i) });
      }
    }
    return out;
  });

  readonly active = computed(() => {
    const i = this.activeIndex();
    const points = this.points();
    if (i === null || points[i] === undefined) return null;
    const p = points[i];
    return {
      date: p.date,
      label: this.pointLabel(p),
      value: p.value,
      x: PAD_L + (i + 0.5) * this.slotWidth(),
    };
  });

  readonly tooltipLeft = computed(() => {
    const a = this.active();
    if (a === null) return 50;
    return Math.min(86, Math.max(14, (a.x / VW) * 100));
  });

  readonly ariaLabel = computed(() => {
    const count = this.points().length;
    const label = this.label();
    const tail = `${count} ${count === 1 ? 'bar' : 'bars'}`;
    return label ? `${label} — ${tail}` : tail;
  });

  toggleView(): void {
    this.tableView.update((v) => !v);
    this.activeIndex.set(null);
  }

  /** The mouse hover snaps to the nearest bar slot. */
  onChartMove(event: MouseEvent): void {
    const points = this.points();
    if (points.length === 0) return;
    const svg = event.currentTarget as SVGSVGElement;
    const rect = svg.getBoundingClientRect();
    if (rect.width === 0) return;
    const viewX = ((event.clientX - rect.left) / rect.width) * VW;
    const slot = this.slotWidth();
    const idx = Math.min(points.length - 1, Math.max(0, Math.floor((viewX - PAD_L) / slot)));
    this.activeIndex.set(idx);
  }

  onKey(event: KeyboardEvent): void {
    const n = this.points().length;
    if (n === 0) return;
    if (event.key === 'Enter') {
      const cur = this.activeIndex();
      if (cur !== null) {
        const p = this.points()[cur];
        if (p !== undefined) this.select.emit(p.date);
      }
      event.preventDefault();
      return;
    }
    const cur = this.activeIndex();
    let next: number | null;
    switch (event.key) {
      case 'ArrowRight':
        next = cur === null ? 0 : Math.min(cur + 1, n - 1);
        break;
      case 'ArrowLeft':
        next = cur === null ? n - 1 : Math.max(cur - 1, 0);
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = n - 1;
        break;
      case 'Escape':
        next = null;
        break;
      default:
        return;
    }
    event.preventDefault();
    this.activeIndex.set(next);
  }

  onBarClick(date: string): void {
    this.select.emit(date);
  }

  /** Currency formatting — the `xm-amount` idiom (locale + regroup +
   * the RangeError fallback for non-ISO codes). */
  fmt(value: number | null): string {
    if (value === null) return '—';
    const locale = this.locale();
    const currency = this.currency();
    if (currency) {
      try {
        return regroup(
          new Intl.NumberFormat(locale, {
            style: 'currency',
            currency,
            useGrouping: true,
          }).format(value),
          locale,
        );
      } catch {
        // Non-ISO code: fall through to the plain decimal.
      }
    }
    return regroup(
      new Intl.NumberFormat(locale, {
        style: 'decimal',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
        useGrouping: true,
      }).format(value),
      locale,
    );
  }

  /** The displayed identity of a point: an explicit categorical label
   * (the snapshot's headline figures) wins, otherwise the formatted
   * date. */
  pointLabel(p: BarPoint): string {
    return p.label ?? this.fmtDate(p.date);
  }

  fmtDate(iso: string): string {
    try {
      return new Intl.DateTimeFormat(this.locale(), {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      }).format(new Date(epochMs(iso)));
    } catch {
      return iso;
    }
  }
}