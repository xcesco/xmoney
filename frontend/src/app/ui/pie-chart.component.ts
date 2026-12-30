import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';

import { PIE_COLOR_CYCLE, type PieColor } from '../core/statement-breakdown';
import { SettingsService } from '../core/settings.service';
import { TranslationKey } from '../core/i18n';
import { regroup } from './format';

/** One inspectable member of an «Altre» slice. */
export interface PieMember {
  readonly label: string;
  readonly value: number;
}

/** One pie slice. `kind: 'other'` is the «Altre» aggregate (the
 * neutral baseline hue + an inspectable member list); `color` is the
 * page-resolved stable hue (the two-month union map — the component
 * only cycles as a gallery fallback). `share` is the fraction of the
 * month's expense total (the legend and the tooltip show it). */
export interface PieSliceInput {
  readonly id: string;
  readonly kind: 'slice' | 'other';
  readonly label: string;
  /** Currency units, magnitude ≥ 0. */
  readonly value: number;
  readonly share: number;
  readonly color?: PieColor;
  readonly members?: readonly PieMember[];
}

const LOCALES: Readonly<Record<'it' | 'en', string>> = { it: 'it-IT', en: 'en-GB' };

// The pie viewport (SVG user units): a centred circle, radius 100.
const CX = 120;
const CY = 120;
const R = 100;
const TWO_PI = Math.PI * 2;
/** The 12-o'clock start angle (clockwise sweeps). */
const START = -Math.PI / 2;

/** One slice's arc path (pie wedges, not a donut: the wedge closes
 * at the centre). A full-circle slice draws two half arcs — a single
 * arc command cannot close a loop. The 2 px surface gap between
 * adjacent slices is the slice stroke (`--xmoney-surface`), the
 * dataviz spacer. */
function arcPath(a0: number, a1: number): string {
  const sweep = a1 - a0;
  const f = (n: number): string => n.toFixed(2);
  const pt = (a: number): string => `${f(CX + R * Math.cos(a))} ${f(CY + R * Math.sin(a))}`;
  if (sweep >= TWO_PI - 1e-6) {
    return (
      `M ${pt(START)} A ${R} ${R} 0 1 1 ${pt(START + Math.PI)} ` +
      `A ${R} ${R} 0 1 1 ${pt(START)} Z`
    );
  }
  const large = sweep > Math.PI ? 1 : 0;
  return `M ${f(CX)} ${f(CY)} L ${pt(a0)} A ${R} ${R} 0 ${large} 1 ${pt(a1)} Z`;
}

/**
 * The generic pie chart of the design system (issue #25): two
 * side-by-side instances compare two months' spending by category,
 * with a stable colour map, an inspectable «Altre» membership and
 * the honest empty note. Slices, legend buttons and the hover
 * tooltip all name the category — identity never rests on the hue
 * alone (the #21/#40 deviation applies).
 *
 * Colours come from the `--xmoney-chart-*` tokens (both themes);
 * text wears the text tokens. The «Altre» slice takes the neutral
 * baseline hue.
 */
@Component({
  selector: 'xm-pie-chart',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [],
  template: `
    <div class="xm-pie" data-testid="xm-pie-chart">
      @if (!slices().length) {
        <p class="xm-pie__empty" data-testid="chart-empty">{{ t('charts.empty') }}</p>
      } @else {
        <div class="xm-pie__plot" (mouseleave)="hover(null)">
          <svg
            class="xm-pie__svg"
            viewBox="0 0 240 240"
            role="img"
            [attr.aria-label]="ariaLabel()"
            data-testid="pie-svg"
          >
            @for (a of arcs(); track a.id) {
              <path
                [class]="arcClass(a)"
                [attr.d]="a.d"
                data-testid="pie-slice"
                (click)="select.emit(a.input)"
                (mouseenter)="hover(a.id)"
              >
                <title>{{ a.input.label }}: {{ fmt(a.input.value) }} · {{ fmtPct(a.input.share) }}</title>
              </path>
            }
          </svg>
          @if (active(); as a) {
            <div class="xm-pie__tooltip" data-testid="pie-tooltip">
              <span class="xm-pie__chip" [class]="chipClass(a.kind, a.color)" aria-hidden="true"></span>
              <span class="xm-pie__tooltip-label">{{ a.input.label }}</span>
              <span class="xm-pie__tooltip-value">{{ fmt(a.input.value) }} · {{ fmtPct(a.input.share) }}</span>
            </div>
          }
        </div>
        <ul class="xm-pie__legend" data-testid="pie-legend">
          @for (s of slices(); track s.id) {
            <li class="xm-pie__legend-row">
              <button
                type="button"
                class="xm-pie__legend-item"
                data-testid="pie-legend-item"
                (click)="select.emit(s)"
                (mouseenter)="hover(s.id)"
                (mouseleave)="hover(null)"
                (focus)="hover(s.id)"
                (blur)="hover(null)"
              >
                <span
                  class="xm-pie__chip"
                  [class]="chipClass(s.kind, colorOf(s, $index))"
                  aria-hidden="true"
                ></span>
                <span class="xm-pie__legend-label">{{ s.label }}</span>
                <span class="xm-pie__legend-value">{{ fmt(s.value) }}</span>
                <span class="xm-pie__legend-share">{{ fmtPct(s.share) }}</span>
              </button>
              @if (s.kind === 'other' && s.members?.length) {
                <button
                  type="button"
                  class="xm-pie__toggle"
                  data-testid="pie-other-toggle"
                  [attr.aria-expanded]="expandedId() === s.id"
                  [attr.aria-label]="t('reports.breakdown.otherMembers')"
                  (click)="toggleOther(s.id)"
                >
                  <span class="material-symbols-outlined" aria-hidden="true">
                    {{ expandedId() === s.id ? 'expand_less' : 'expand_more' }}
                  </span>
                </button>
                @if (expandedId() === s.id) {
                  <ul class="xm-pie__members" data-testid="pie-members">
                    @for (m of s.members ?? []; track $index) {
                      <li>
                        <span class="xm-pie__member-label">{{ m.label }}</span>
                        <span class="xm-pie__member-value">{{ fmt(m.value) }}</span>
                      </li>
                    }
                  </ul>
                }
              }
            </li>
          }
        </ul>
      }
    </div>
  `,
  styleUrl: './pie-chart.component.scss',
})
export class PieChartComponent {
  private readonly settings = inject(SettingsService);

  /** The slices to draw, in display order (magnitude descending). */
  readonly slices = input.required<readonly PieSliceInput[]>();
  /** An optional chart label for the aria-label. */
  readonly label = input<string>('');
  /** Currency units of every plotted value (null = plain decimals). */
  readonly currency = input<string | null>('EUR');

  /** Emits the selected slice (the detail-dialog affordance). */
  readonly select = output<PieSliceInput>();

  /** The hovered/focused slice id (the tooltip), null = idle. */
  readonly activeId = signal<string | null>(null);
  /** The expanded «Altre» slice id (the member list). */
  readonly expandedId = signal<string | null>(null);

  /** Translates in the current language (tracks `settings.language`). */
  readonly t = (key: TranslationKey, params?: Record<string, string>): string =>
    this.settings.t(key, params);

  private readonly locale = computed(() => LOCALES[this.settings.language()]);

  /** The resolved arcs: shares are normalised to a full circle (the
   * wedge geometry never depends on rounding drift), colours come
   * from the page's stable map (the index cycle is the gallery
   * fallback only). */
  readonly arcs = computed(() => {
    const slices = this.slices();
    const total = slices.reduce((sum, s) => sum + Math.max(0, s.share), 0);
    let angle = START;
    return slices.map((s, i) => {
      const share = total > 0 ? Math.max(0, s.share) / total : 0;
      const sweep = share * TWO_PI;
      const a0 = angle;
      angle += sweep;
      return {
        id: s.id,
        input: s,
        kind: s.kind,
        color: this.colorOf(s, i),
        d: arcPath(a0, a0 + sweep),
      };
    });
  });

  readonly active = computed(() => {
    const id = this.activeId();
    if (id === null) return null;
    return this.arcs().find((a) => a.id === id) ?? null;
  });

  readonly ariaLabel = computed(() => {
    const count = this.slices().length;
    const label = this.label();
    const tail = `${count} ${count === 1 ? 'slice' : 'slices'}`;
    return label ? `${label} — ${tail}` : tail;
  });

  hover(id: string | null): void {
    this.activeId.set(id);
  }

  toggleOther(id: string): void {
    this.expandedId.update((cur) => (cur === id ? null : id));
  }

  /** The slice's hue: the page-resolved colour, else the index cycle. */
  colorOf(s: PieSliceInput, index: number): PieColor {
    return s.color ?? PIE_COLOR_CYCLE[index % PIE_COLOR_CYCLE.length];
  }

  arcClass(a: { id: string; kind: 'slice' | 'other'; color: PieColor }): string {
    const active = this.activeId() !== null && this.active()?.id === a.id;
    return (
      'xm-pie__slice' +
      sliceModifier(a.kind, a.color) +
      (active ? ' xm-pie__slice--active' : '')
    );
  }

  chipClass(kind: 'slice' | 'other', color: PieColor): string {
    return 'xm-pie__chip' + chipModifier(kind, color);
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

  fmtPct(share: number): string {
    try {
      return new Intl.NumberFormat(this.locale(), {
        style: 'percent',
        maximumFractionDigits: 1,
      }).format(share);
    } catch {
      return `${(share * 100).toFixed(1)}%`;
    }
  }
}

function sliceModifier(kind: 'slice' | 'other', color: PieColor): string {
  return kind === 'other' ? ' xm-pie__slice--other' : ` xm-pie__slice--${color}`;
}

function chipModifier(kind: 'slice' | 'other', color: PieColor): string {
  return kind === 'other' ? ' xm-pie__chip--other' : ` xm-pie__chip--${color}`;
}