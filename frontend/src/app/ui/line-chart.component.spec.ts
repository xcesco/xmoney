import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';

import { ChartMarker, ChartSeries, LineChartComponent } from './line-chart.component';

const SERIES: ChartSeries[] = [
  {
    label: 'Valore di mercato',
    color: 'chart-1',
    points: [
      { date: '2026-01-01', value: 1000 },
      { date: '2026-02-01', value: 1500 },
      { date: '2026-03-01', value: null },
      { date: '2026-04-01', value: 2_750_000 },
    ],
  },
  {
    label: 'Costo investito',
    color: 'chart-2',
    points: [
      { date: '2026-01-01', value: 900 },
      { date: '2026-02-01', value: 1400 },
      { date: '2026-03-01', value: 1600 },
      { date: '2026-04-01', value: 2_600_000 },
    ],
  },
];

const MARKERS: ChartMarker[] = [
  { date: '2026-02-01', kind: 'buy' },
  { date: '2026-04-01', kind: 'sell' },
  // Before any valid value on the base series → skipped.
  { date: '2025-12-01', kind: 'buy' },
];

function render(): { fixture: ComponentFixture<LineChartComponent>; root: HTMLElement } {
  const fixture = TestBed.createComponent(LineChartComponent);
  fixture.componentRef.setInput('series', SERIES);
  fixture.componentRef.setInput('markers', MARKERS);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  return { fixture, root };
}

describe('xm-line-chart (EPIC #3 / issue #9)', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
  });

  it('renders the honest empty note with no series', () => {
    const fixture = TestBed.createComponent(LineChartComponent);
    fixture.componentRef.setInput('series', []);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="chart-empty"]')?.textContent).toContain(
      'Nessun dato da rappresentare.',
    );
    expect(root.querySelector('[data-testid="chart-svg"]')).toBeNull();
  });

  it('draws one path per series and breaks the line at null gaps', () => {
    const { root } = render();
    const paths = root.querySelectorAll('path.xm-chart__line');
    expect(paths).toHaveLength(2);
    // The first series has a null on 2026-03-01: the path must hold
    // two runs (two `M` commands), never a straight jump over the gap.
    const d = paths[0].getAttribute('d') ?? '';
    expect(d.split('M').length - 1).toBe(2);
    // The gap-less series stays a single run.
    const d2 = paths[1].getAttribute('d') ?? '';
    expect(d2.split('M').length - 1).toBe(1);
  });

  it('places buy/sell markers on the base series and skips value-less ones', () => {
    const { root } = render();
    const markers = root.querySelectorAll('path.xm-chart__marker');
    // 2025-12-01 predates every valid value → dropped.
    expect(markers).toHaveLength(2);
    expect(markers[0].getAttribute('data-kind')).toBe('buy');
    expect(markers[0].querySelector('title')?.textContent).toContain('Acquisto');
    expect(markers[1].getAttribute('data-kind')).toBe('sell');
    expect(markers[1].querySelector('title')?.textContent).toContain('Vendita');
  });

  it('shows the legend and the direct end-labels for two series', () => {
    const { root } = render();
    const legend = root.querySelector('[data-testid="chart-legend"]');
    expect(legend).not.toBeNull();
    expect(legend?.querySelectorAll('.xm-chart__legend-item')).toHaveLength(2);
    const endlabs = root.querySelectorAll('text.xm-chart__endlab');
    expect(endlabs).toHaveLength(2);
    expect(endlabs[0].textContent?.trim()).toBe('Valore di mercato');
    expect(endlabs[1].textContent?.trim()).toBe('Costo investito');
  });

  it('drives the crosshair and the tooltip with the keyboard', () => {
    const { fixture, root } = render();
    const plot = root.querySelector<HTMLElement>('.xm-chart__plot')!;
    expect(root.querySelector('[data-testid="chart-tooltip"]')).toBeNull();

    plot.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    fixture.detectChanges();
    let tooltip = root.querySelector('[data-testid="chart-tooltip"]');
    expect(tooltip).not.toBeNull();
    expect(tooltip?.querySelector('.xm-chart__tooltip-date')?.textContent).toContain('2026');
    // The first date's value, it-IT grouped with the apostrophe.
    expect(tooltip?.textContent).toContain("1'000,00");

    plot.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    fixture.detectChanges();
    tooltip = root.querySelector('[data-testid="chart-tooltip"]');
    expect(tooltip?.textContent).toContain("1'500,00");

    plot.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="chart-tooltip"]')?.textContent).toContain(
      "2'750'000,00",
    );

    plot.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="chart-tooltip"]')).toBeNull();
  });

  it('snaps the mouse crosshair to the nearest date', () => {
    const { fixture, root } = render();
    const svg = root.querySelector('svg')!;
    // happy-dom reports a zero-sized box; pin the mapping the maths
    // assumes (viewBox units == CSS pixels at 860 px wide).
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
    svg.dispatchEvent(new MouseEvent('mousemove', { clientX: 640, bubbles: true }));
    fixture.detectChanges();
    const tooltip = root.querySelector('[data-testid="chart-tooltip"]');
    // 640/860 of the viewport is past mid-plot → the 2026-04-01 point.
    expect(tooltip?.textContent).toContain("2'750'000,00");
    svg.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="chart-tooltip"]')).toBeNull();
  });

  it('toggles to the table twin (null cells stay dashes)', () => {
    const { fixture, root } = render();
    root.querySelector<HTMLButtonElement>('[data-testid="chart-view-toggle"]')!.click();
    fixture.detectChanges();

    const table = root.querySelector('[data-testid="chart-table"]');
    expect(table).not.toBeNull();
    const rows = table?.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(4); // every date of the union
    // The null observation renders an em dash, never a zero.
    const march = rows?.[2];
    expect(march?.querySelectorAll('td')[0].textContent).toContain('—');
    expect(march?.querySelectorAll('td')[1].textContent).toContain("1'600,00");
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
    expect(cell?.textContent).toContain('1');
    expect(cell?.textContent).not.toContain('TEST');
  });

  it('dots a sparse series so a single observation stays visible', () => {
    const fixture = TestBed.createComponent(LineChartComponent);
    // Issue #16's single-observation case: a zero-length path is
    // invisible — the dot carries the observation.
    fixture.componentRef.setInput('series', [
      { label: 'Net worth', color: 'chart-1', points: [{ date: '2026-06-30', value: 1234.5 }] },
    ]);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const dots = root.querySelectorAll('circle.xm-chart__dot');
    expect(dots).toHaveLength(1);
    expect(dots[0].getAttribute('data-color')).toBe('chart-1');

    // The null gap never dots (an honest hole, not a zero).
    fixture.componentRef.setInput('series', [
      {
        label: 'Net worth',
        color: 'chart-1',
        points: [
          { date: '2026-05-31', value: 1000 },
          { date: '2026-06-30', value: null },
        ],
      },
    ]);
    fixture.detectChanges();
    expect(root.querySelectorAll('circle.xm-chart__dot')).toHaveLength(1);

    // A dense series stays a pure line.
    const dense = Array.from({ length: 13 }, (_, i) => ({
      date: `2026-${String(i + 1).padStart(2, '0')}-01`,
      value: 1000 + i,
    }));
    fixture.componentRef.setInput('series', [{ label: 'Net worth', color: 'chart-1', points: dense }]);
    fixture.detectChanges();
    expect(root.querySelectorAll('circle.xm-chart__dot')).toHaveLength(0);
  });

  it('renders the optional gap note when a page passes one', () => {
    const fixture = TestBed.createComponent(LineChartComponent);
    fixture.componentRef.setInput('series', SERIES);
    fixture.componentRef.setInput('note', 'investments.chart.gaps');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('.xm-chart__note')?.textContent).toContain(
      'interruzioni della linea',
    );
  });
});