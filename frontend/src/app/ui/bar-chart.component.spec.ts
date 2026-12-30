import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';

import { BarChartComponent, BarPoint } from './bar-chart.component';

const POINTS: BarPoint[] = [
  { date: '2026-01-31', value: 2395 },
  { date: '2026-02-28', value: 2295 },
  { date: '2026-03-31', value: 1780.1 },
  { date: '2026-04-30', value: null },
];

/** Mixed polarity: the zero baseline must sit inside the plot. */
const MIXED: BarPoint[] = [
  { date: '2026-01-31', value: 100 },
  { date: '2026-02-28', value: -500 },
];

function render(points: BarPoint[] = POINTS): {
  fixture: ComponentFixture<BarChartComponent>;
  root: HTMLElement;
} {
  const fixture = TestBed.createComponent(BarChartComponent);
  fixture.componentRef.setInput('points', points);
  fixture.componentRef.setInput('label', 'Patrimonio netto');
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  return { fixture, root };
}

/** happy-dom reports a zero-sized box; pin the mapping the maths
 * assumes (viewBox units == CSS pixels at 860 px wide). */
function pinViewport(svg: SVGSVGElement): void {
  vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: 860,
    height: 340,
    right: 860,
    bottom: 340,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect);
}

describe('xm-bar-chart (issue #20)', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
  });

  it('renders the honest empty note with no points', () => {
    const { root } = render([]);
    expect(root.querySelector('[data-testid="chart-empty"]')?.textContent).toContain(
      'Nessun dato da rappresentare.',
    );
    expect(root.querySelector('[data-testid="chart-svg"]')).toBeNull();
  });

  it('draws one bar per point and leaves the null gap empty', () => {
    const { root } = render();
    const bars = root.querySelectorAll('path.xm-chart__fill');
    expect(bars).toHaveLength(4);
    // The null observation renders an empty path, never a zero bar.
    expect(bars[3].getAttribute('d')).toBe('');
    expect(bars[0].getAttribute('d')).not.toBe('');
    // The data end carries the 4 px rounding (a `Q` command), the
    // baseline end stays square.
    expect(bars[0].getAttribute('d')).toContain('Q');
  });

  it('gives a zero value a hairline sliver on the baseline', () => {
    const { root } = render([{ date: '2026-01-31', value: 0 }]);
    const bar = root.querySelector('path.xm-chart__fill');
    expect(bar?.getAttribute('d')).not.toBe('');
  });

  it('anchors the bars to the zero baseline with negative bars below it', () => {
    const { root } = render(MIXED);
    const baseline = root.querySelector('line.xm-chart__baseline');
    const yZero = Number(baseline?.getAttribute('y1'));
    // Mixed polarity: the zero line sits strictly inside the plot.
    expect(yZero).toBeGreaterThan(18);
    expect(yZero).toBeLessThan(18 + 278);
    const bars = root.querySelectorAll('path.xm-chart__fill');
    // The path's coordinates are x,y pairs — the odd ones are y.
    const yOf = (el: Element): number[] => {
      const coords = (el.getAttribute('d')?.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
      return coords.filter((_, i) => i % 2 === 1);
    };
    // The negative bar's geometry hangs below the baseline…
    expect(Math.max(...yOf(bars[1]))).toBeGreaterThan(yZero);
    // …the positive one stays above it.
    expect(Math.min(...yOf(bars[0]))).toBeLessThan(yZero);
  });

  it('drives the tooltip with the keyboard (null shows the dash)', () => {
    const { fixture, root } = render();
    const plot = root.querySelector<HTMLElement>('.xm-chart__plot')!;
    expect(root.querySelector('[data-testid="chart-tooltip"]')).toBeNull();

    plot.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    fixture.detectChanges();
    let tooltip = root.querySelector('[data-testid="chart-tooltip"]');
    expect(tooltip).not.toBeNull();
    expect(tooltip?.querySelector('.xm-chart__tooltip-date')?.textContent).toContain('2026');
    // it-IT grouped with the apostrophe.
    expect(tooltip?.textContent).toContain("2'395,00");

    plot.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    fixture.detectChanges();
    // The null point's tooltip is the em dash, never a zero.
    expect(root.querySelector('[data-testid="chart-tooltip"]')?.textContent).toContain('—');

    plot.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="chart-tooltip"]')).toBeNull();
  });

  it('snaps the mouse hover to the nearest bar slot', () => {
    const { fixture, root } = render();
    const svg = root.querySelector('svg')!;
    pinViewport(svg);
    // Slot = 780/4 = 195 px: clientX 300 lands in slot 1.
    svg.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, bubbles: true }));
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="chart-tooltip"]')?.textContent).toContain(
      "2'295,00",
    );
    svg.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="chart-tooltip"]')).toBeNull();
  });

  it('emits the clicked bar date and the Enter key selection', () => {
    const { fixture, root } = render();
    const emitted: string[] = [];
    fixture.componentInstance.select.subscribe((date) => emitted.push(date));

    const bars = root.querySelectorAll('path.xm-chart__fill');
    (bars[0] as SVGPathElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(emitted).toEqual(['2026-01-31']);

    const plot = root.querySelector<HTMLElement>('.xm-chart__plot')!;
    // ArrowRight from idle lands on bar 0 (the keyboard test pins
    // that); a second press advances to bar 1, Enter emits it.
    plot.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    plot.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    plot.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(emitted).toEqual(['2026-01-31', '2026-02-28']);
  });

  it('labels a categorical axis when the points carry one', () => {
    const HEADLINES: BarPoint[] = [
      { date: 'assets', value: 6859.75, label: 'Attività' },
      { date: 'liabilities', value: -200, label: 'Passività' },
      { date: 'net-worth', value: 6659.75, label: 'Patrimonio netto' },
    ];
    const { fixture, root } = render(HEADLINES);
    // The x ticks carry the labels, never the raw axis ids.
    const ticks = Array.from(root.querySelectorAll('text.xm-chart__tick')).map((el) =>
      (el.textContent ?? '').trim(),
    );
    expect(ticks).toContain('Attività');
    expect(ticks).toContain('Passività');
    expect(ticks).toContain('Patrimonio netto');
    // The bar titles use the same identity…
    const title = root.querySelector('path.xm-chart__fill title');
    expect(title?.textContent).toContain('Attività');
    // …and so does the hover tooltip (slot 0 = clientX < 64 + 260).
    const svg = root.querySelector('svg')!;
    pinViewport(svg);
    svg.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, bubbles: true }));
    fixture.detectChanges();
    expect(
      root.querySelector('[data-testid="chart-tooltip"] .xm-chart__tooltip-date')?.textContent,
    ).toContain('Attività');
    // The table twin shows the labels too.
    root.querySelector<HTMLButtonElement>('[data-testid="chart-view-toggle"]')!.click();
    fixture.detectChanges();
    const rows = root.querySelectorAll('[data-testid="chart-table"] tbody tr');
    expect(rows[0]?.querySelector('th')?.textContent).toContain('Attività');
  });

  it('toggles to the table twin (the null cell stays a dash)', () => {
    const { fixture, root } = render();
    root.querySelector<HTMLButtonElement>('[data-testid="chart-view-toggle"]')!.click();
    fixture.detectChanges();

    const table = root.querySelector('[data-testid="chart-table"]');
    expect(table).not.toBeNull();
    const rows = table?.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(4);
    expect(rows?.[0]?.textContent).toContain("2'395,00");
    // The null observation renders an em dash, never a zero.
    expect(rows?.[3]?.querySelectorAll('td')[0].textContent).toContain('—');
    expect(root.querySelector('[data-testid="chart-svg"]')).toBeNull();

    // Back to the chart.
    root.querySelector<HTMLButtonElement>('[data-testid="chart-view-toggle"]')!.click();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="chart-svg"]')).not.toBeNull();
  });

  it('falls back to plain decimals for a non-ISO currency', () => {
    const { fixture, root } = render();
    root.querySelector<HTMLButtonElement>('[data-testid="chart-view-toggle"]')!.click();
    fixture.componentRef.setInput('currency', 'TEST');
    fixture.detectChanges();
    const cell = root.querySelector('[data-testid="chart-table"] tbody tr td');
    expect(cell?.textContent).toContain("2'395,00");
    expect(cell?.textContent).not.toContain('TEST');
  });

  it('renders the optional note when a page passes one', () => {
    const { fixture, root } = render();
    fixture.componentRef.setInput('note', 'investments.chart.gaps');
    fixture.detectChanges();
    expect(root.querySelector('.xm-chart__note')?.textContent).toContain(
      'interruzioni della linea',
    );
  });

  it('carries the label in the aria-label', () => {
    const { root } = render();
    const plot = root.querySelector<HTMLElement>('.xm-chart__plot')!;
    expect(plot.getAttribute('aria-label')).toBe('Patrimonio netto — 4 bars');
  });
});