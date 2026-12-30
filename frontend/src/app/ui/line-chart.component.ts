import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';

import { SettingsService } from '../core/settings.service';
import { TranslationKey } from '../core/i18n';
import { regroup } from './format';

/** One plotted observation: `value === null` is a **gap** (nothing
 * observed/valuable at that date) — never an invented zero. */
export interface ChartPoint {
  readonly date: string;
  readonly value: number | null;
}

/** A chart series hue: the theme token name (issue #21 extends the
 * validated pair to four slots — the account-history view compares N
 * accounts). Both themes swap the hue with the surface (ADR-032). */
export type ChartColor = 'chart-1' | 'chart-2' | 'chart-3' | 'chart-4';

/** One series. `color` names the theme token slot so both themes swap
 * the hue with the surface (ADR-032). */
export interface ChartSeries {
  readonly label: string;
  readonly color: ChartColor;
  readonly points: ChartPoint[];
}

/** An event marker on the **first** series: `buy` points up, `sell`
 * points down; the y position is the last valid value at or before
 * the marker date (skipped when there is none). */
export interface ChartMarker {
  readonly date: string;
  readonly kind: 'buy' | 'sell';
}

const LOCALES: Readonly<Record<'it' | 'en', string>> = { it: 'it-IT', en: 'en-GB' };

/** A series with at most this many dates is SPARSE: the dots render
 * per observation. A single point would otherwise draw a zero-length
 * path (invisible) — issue #16's single-observation case. */
const SPARSE_DOT_MAX = 12;

// The chart viewport (SVG user units). The right pad carries the
// direct end-labels (swatch + name) the dataviz method requires for
// ≥ 2 series; the component scales to the container width and the
// aspect ratio is preserved, so mouse→data maths stays linear.
const VW = 860;
const VH = 340;
const PAD_L = 64;
const PAD_R = 150;
const PAD_T = 18;
const PAD_B = 36;
const PLOT_W = VW - PAD_L - PAD_R;
const PLOT_H = VH - PAD_T - PAD_B;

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
 * The generic line chart of the design system (EPIC #3 / issue #9):
 * one or two currency series over a date axis, event markers,
 * crosshair + tooltip (mouse **and** keyboard), a table-view twin and
 * the honest empty note. Gaps in the data break the line — a missing
 * observation is visible, never interpolated into a straight run.
 *
 * Colours come from the `--xmoney-chart-*` tokens (both themes
 * validated against their own surface); text wears the text tokens,
 * the coloured swatch beside it carries the identity.
 */
@Component({
  selector: 'xm-line-chart',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [],
  template: `
    <div class="xm-chart" data-testid="xm-line-chart">
      @if (!hasData()) {
        <p class="xm-chart__empty" data-testid="chart-empty">{{ t('charts.empty') }}</p>
      } @else {
        <div class="xm-chart__bar">
          @if (series().length >= 2) {
            <span class="xm-chart__legend" data-testid="chart-legend">
              @for (s of series(); track s.label) {
                <span class="xm-chart__legend-item">
                  <span class="xm-chart__swatch" [attr.data-color]="s.color"></span>
                  {{ s.label }}
                </span>
              }
            </span>
          }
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
                  @for (s of series(); track s.label) {
                    <th scope="col">{{ s.label }}</th>
                  }
                </tr>
              </thead>
              <tbody>
                @for (d of dates(); track d) {
                  <tr>
                    <th scope="row">{{ fmtDate(d) }}</th>
                    @for (s of series(); track s.label) {
                      <td>{{ fmt(valueOf(s, d)) }}</td>
                    }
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
                [attr.y1]="padTop + plotHeight"
                [attr.x2]="padLeft + plotWidth"
                [attr.y2]="padTop + plotHeight"
              />
              @for (tick of xTicks(); track tick.date) {
                <text class="xm-chart__tick" [attr.x]="tick.x" y="328" text-anchor="middle">
                  {{ fmtDate(tick.date) }}
                </text>
              }
              @for (p of paths(); track p.label) {
                <path class="xm-chart__line" [attr.d]="p.d" [attr.data-color]="p.color" />
              }
              @for (d of sparseDots(); track d.key) {
                <circle
                  class="xm-chart__dot"
                  [attr.cx]="d.x.toFixed(1)"
                  [attr.cy]="d.y.toFixed(1)"
                  r="4"
                  [attr.data-color]="d.color"
                />
              }
              @for (m of markerMarks(); track m.date + m.kind) {
                <path
                  class="xm-chart__marker"
                  [attr.d]="m.d"
                  [attr.data-color]="baseColor()"
                  [attr.data-kind]="m.kind"
                >
                  <title>
                    {{ m.kind === 'buy' ? t('charts.markerBuy') : t('charts.markerSell') }}
                  </title>
                </path>
              }
              @if (active(); as a) {
                <line
                  class="xm-chart__crosshair"
                  [attr.x1]="a.x"
                  [attr.y1]="padTop"
                  [attr.x2]="a.x"
                  [attr.y2]="padTop + plotHeight"
                />
              }
              @for (l of endLabels(); track l.label) {
                <line
                  class="xm-chart__endlab-line"
                  [attr.x1]="l.x + 5"
                  [attr.y1]="l.y"
                  [attr.x2]="l.x + 17"
                  [attr.y2]="l.y"
                  [attr.data-color]="l.color"
                />
                <text class="xm-chart__endlab" [attr.x]="l.x + 21" [attr.y]="l.y + 4">
                  {{ l.label }}
                </text>
              }
            </svg>
            @if (active(); as a) {
              <div
                class="xm-chart__tooltip"
                data-testid="chart-tooltip"
                [style.left.%]="tooltipLeft()"
              >
                <p class="xm-chart__tooltip-date">{{ fmtDate(a.date) }}</p>
                @for (v of a.values; track v.label) {
                  <p class="xm-chart__tooltip-row">
                    <span class="xm-chart__swatch" [attr.data-color]="v.color"></span>
                    {{ v.label }}: {{ fmt(v.value) }}
                  </p>
                }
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
  styleUrl: './line-chart.component.scss',
})
export class LineChartComponent {
  private readonly settings = inject(SettingsService);

  readonly series = input.required<readonly ChartSeries[]>();
  readonly markers = input<readonly ChartMarker[]>([]);
  /** Currency units of every plotted value (null = plain decimals). */
  readonly currency = input<string | null>('EUR');
  /** An optional i18n note under the chart (e.g. the gap legend). */
  readonly note = input<TranslationKey | null>(null);

  readonly tableView = signal(false);
  /** The crosshair's date index into [[dates]], null = idle. */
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

  /** The union of every series' dates, ascending — the x-axis domain. */
  readonly dates = computed<string[]>(() => {
    const set = new Set<string>();
    for (const s of this.series()) {
      for (const p of s.points) set.add(p.date);
    }
    return [...set].sort();
  });

  readonly hasData = computed(() => this.dates().length > 0);

  private readonly yDomain = computed<[number, number]>(() => {
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    for (const s of this.series()) {
      for (const p of s.points) {
        if (p.value === null) continue;
        if (p.value < lo) lo = p.value;
        if (p.value > hi) hi = p.value;
      }
    }
    if (lo > hi) return [0, 1];
    if (lo === hi) {
      if (lo === 0) return [0, 1];
      const pad = Math.abs(lo) * 0.1;
      return [lo - pad, hi + pad];
    }
    const pad = (hi - lo) * 0.08;
    return [lo - pad, hi + pad];
  });

  private xFor(date: string): number {
    const dates = this.dates();
    const t0 = epochMs(dates[0]);
    const t1 = epochMs(dates[dates.length - 1]);
    const t = epochMs(date);
    const frac = t1 === t0 ? 0.5 : (t - t0) / (t1 - t0);
    return PAD_L + frac * PLOT_W;
  }

  private yFor(value: number): number {
    const [lo, hi] = this.yDomain();
    const frac = (value - lo) / (hi - lo);
    return PAD_T + (1 - frac) * PLOT_H;
  }

  /** The series paths: `null` values **break** the line (one `M` per
   * contiguous run of observations). */
  readonly paths = computed(() =>
    this.series().map((s) => ({ label: s.label, color: s.color, d: this.buildPath(s.points) })),
  );

  /** One dot per observation of a sparse series (≤ `SPARSE_DOT_MAX`
   * dates): a single point stays visible, a handful of month-ends
   * reads as dots. A dense series is a pure line (issue #16). */
  readonly sparseDots = computed(() => {
    if (this.dates().length === 0 || this.dates().length > SPARSE_DOT_MAX) return [];
    const out: { x: number; y: number; color: ChartColor; key: string }[] = [];
    for (const s of this.series()) {
      for (const p of s.points) {
        if (p.value === null) continue;
        out.push({
          x: this.xFor(p.date),
          y: this.yFor(p.value),
          color: s.color,
          key: `${s.label}:${p.date}`,
        });
      }
    }
    return out;
  });

  private buildPath(points: ChartPoint[]): string {
    const runs: string[] = [];
    let open = false;
    let d = '';
    for (const p of points) {
      if (p.value === null) {
        if (open) {
          runs.push(d);
          d = '';
          open = false;
        }
        continue;
      }
      const x = this.xFor(p.date).toFixed(1);
      const y = this.yFor(p.value).toFixed(1);
      d += open ? ` L ${x} ${y}` : ` M ${x} ${y}`;
      open = true;
    }
    if (open) runs.push(d);
    return runs.join(' ');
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

  /** Up to five evenly spread dates (all of them when few). */
  readonly xTicks = computed(() => {
    const dates = this.dates();
    if (dates.length === 0) return [];
    if (dates.length <= 6) {
      return dates.map((date) => ({ date, x: this.xFor(date) }));
    }
    const out: { date: string; x: number }[] = [];
    for (let k = 0; k < 5; k += 1) {
      const date = dates[Math.round((k * (dates.length - 1)) / 4)];
      if (!out.some((o) => o.date === date)) out.push({ date, x: this.xFor(date) });
    }
    return out;
  });

  /** Direct end-labels: one per series that ends on a real value. */
  readonly endLabels = computed(() => {
    const out: { label: string; color: ChartColor; x: number; y: number }[] = [];
    for (const s of this.series()) {
      let last: ChartPoint | null = null;
      for (const p of s.points) {
        if (p.value !== null) last = p;
      }
      if (last === null || last.value === null) continue;
      out.push({
        label: s.label,
        color: s.color,
        x: this.xFor(last.date),
        y: this.yFor(last.value),
      });
    }
    return out;
  });

  readonly baseColor = computed<ChartColor>(() => this.series()[0]?.color ?? 'chart-1');

  readonly markerMarks = computed(() => {
    const base = this.series()[0];
    if (base === undefined) return [];
    const color = base.color;
    const out: { d: string; date: string; kind: 'buy' | 'sell'; color: ChartColor }[] = [];
    for (const m of this.markers()) {
      // The marker rides the line: the last valid value at or before
      // the marker date on the base series (ISO dates compare
      // lexicographically; the points arrive date-ordered).
      let value: number | null = null;
      for (const p of base.points) {
        if (p.date > m.date) break;
        if (p.value !== null) value = p.value;
      }
      if (value === null) continue;
      const x = this.xFor(m.date);
      const y = this.yFor(value);
      // Buy = triangle up (above the point), sell = triangle down;
      // 2 px surface ring keeps both legible over the line.
      const d =
        m.kind === 'buy'
          ? `M ${x.toFixed(1)} ${(y - 11).toFixed(1)} L ${(x + 6).toFixed(1)} ${(y - 1.5).toFixed(1)} L ${(x - 6).toFixed(1)} ${(y - 1.5).toFixed(1)} Z`
          : `M ${x.toFixed(1)} ${(y + 11).toFixed(1)} L ${(x + 6).toFixed(1)} ${(y + 1.5).toFixed(1)} L ${(x - 6).toFixed(1)} ${(y + 1.5).toFixed(1)} Z`;
      out.push({ d, date: m.date, kind: m.kind, color });
    }
    return out;
  });

  readonly active = computed(() => {
    const i = this.activeIndex();
    const dates = this.dates();
    if (i === null || dates[i] === undefined) return null;
    const date = dates[i];
    const values = this.series().map((s) => ({
      label: s.label,
      color: s.color,
      value: this.valueOf(s, date),
    }));
    return { date, x: this.xFor(date), values };
  });

  readonly tooltipLeft = computed(() => {
    const a = this.active();
    if (a === null) return 50;
    return Math.min(86, Math.max(14, (a.x / VW) * 100));
  });

  readonly ariaLabel = computed(() => {
    const labels = this.series().map((s) => s.label).join(', ');
    const count = this.dates().length;
    return `${labels} — ${count} ${count === 1 ? 'date' : 'dates'}`;
  });

  toggleView(): void {
    this.tableView.update((v) => !v);
    this.activeIndex.set(null);
  }

  onChartMove(event: MouseEvent): void {
    const dates = this.dates();
    if (dates.length === 0) return;
    const svg = event.currentTarget as SVGSVGElement;
    const rect = svg.getBoundingClientRect();
    if (rect.width === 0) return;
    const viewX = ((event.clientX - rect.left) / rect.width) * VW;
    const t0 = epochMs(dates[0]);
    const t1 = epochMs(dates[dates.length - 1]);
    const t = t0 + ((viewX - PAD_L) / PLOT_W) * (t1 - t0);
    let best = 0;
    let bestDist = Number.POSITIVE_INFINITY;
    dates.forEach((d, i) => {
      const dist = Math.abs(epochMs(d) - t);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    });
    this.activeIndex.set(best);
  }

  onKey(event: KeyboardEvent): void {
    const n = this.dates().length;
    if (n === 0) return;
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

  protected valueOf(series: ChartSeries, date: string): number | null {
    const point = series.points.find((p) => p.date === date);
    return point === undefined ? null : point.value;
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