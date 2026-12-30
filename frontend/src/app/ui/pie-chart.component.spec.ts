import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';

import { PieChartComponent, PieSliceInput } from './pie-chart.component';

/** A realistic month: two named slices + the «Altre» aggregate with
 * an inspectable membership. */
const SLICES: PieSliceInput[] = [
  { id: '1', kind: 'slice', label: 'Alimentari', value: 700, share: 0.7, color: 'chart-1' },
  { id: '2', kind: 'slice', label: 'Affitti', value: 200, share: 0.2, color: 'chart-2' },
  {
    id: 'other',
    kind: 'other',
    label: 'Altre',
    value: 100,
    share: 0.1,
    members: [
      { label: 'Trasporti', value: 60 },
      { label: 'Tempo libero', value: 40 },
    ],
  },
];

function render(slices: PieSliceInput[] = SLICES): {
  fixture: ComponentFixture<PieChartComponent>;
  root: HTMLElement;
} {
  const fixture = TestBed.createComponent(PieChartComponent);
  fixture.componentRef.setInput('slices', slices);
  fixture.componentRef.setInput('label', 'Spese mensili');
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  return { fixture, root };
}

describe('xm-pie-chart (issue #25)', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
  });

  it('renders the honest empty note with no slices', () => {
    const { root } = render([]);
    expect(root.querySelector('[data-testid="chart-empty"]')?.textContent).toContain(
      'Nessun dato da rappresentare.',
    );
    expect(root.querySelector('[data-testid="pie-svg"]')).toBeNull();
    expect(root.querySelector('[data-testid="pie-legend"]')).toBeNull();
  });

  it('draws one wedge per slice with the page-resolved colour class', () => {
    const { root } = render();
    const slices = root.querySelectorAll('[data-testid="pie-slice"]');
    expect(slices).toHaveLength(3);
    expect(slices[0].getAttribute('class')).toContain('xm-pie__slice--chart-1');
    expect(slices[1].getAttribute('class')).toContain('xm-pie__slice--chart-2');
    expect(slices[2].getAttribute('class')).toContain('xm-pie__slice--other');
    // A wedge closes at the centre (an `L` command); the geometry is
    // never empty.
    expect(slices[0].getAttribute('d')).toContain('L');
  });

  it('draws a full circle (two half arcs) for a single slice', () => {
    const { root } = render([
      { id: '1', kind: 'slice', label: 'Solo', value: 100, share: 1, color: 'chart-1' },
    ]);
    const d = root.querySelector('[data-testid="pie-slice"]')?.getAttribute('d') ?? '';
    expect(d.match(/A/g)).toHaveLength(2);
    expect(d).not.toContain('L');
  });

  it('cycles the hues as a gallery fallback when no colour is passed', () => {
    const five: PieSliceInput[] = ['a', 'b', 'c', 'd', 'e'].map((label, i) => ({
      id: String(i),
      kind: 'slice',
      label,
      value: 10,
      share: 0.2,
    }));
    const { root } = render(five);
    const slices = root.querySelectorAll('[data-testid="pie-slice"]');
    expect(slices[0].getAttribute('class')).toContain('xm-pie__slice--chart-1');
    expect(slices[3].getAttribute('class')).toContain('xm-pie__slice--chart-4');
    // The 5th cycles back to chart-1 (the #21 deviation precedent).
    expect(slices[4].getAttribute('class')).toContain('xm-pie__slice--chart-1');
  });

  it('names every slice in the legend with amount and share', () => {
    const { fixture, root } = render();
    const items = root.querySelectorAll('[data-testid="pie-legend-item"]');
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toContain('Alimentari');
    expect(items[0].textContent).toContain('700,00');
    expect(items[0].textContent).toContain('70%');
    expect(items[2].textContent).toContain('Altre');
    expect(items[2].textContent).toContain('10%');
    // The tooltip carries the same identity (hover). The it-IT
    // currency separator is a narrow no-break space — pin the digits.
    const slice = root.querySelector('[data-testid="pie-slice"]')!;
    slice.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    fixture.detectChanges();
    const tooltip = root.querySelector('[data-testid="pie-tooltip"]');
    expect(tooltip?.textContent).toContain('Alimentari');
    expect(tooltip?.textContent).toContain('700,00');
    root.querySelector<HTMLElement>('.xm-pie__plot')!
      .dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="pie-tooltip"]')).toBeNull();
  });

  it('keeps the «Altre» membership inspectable', () => {
    const { fixture, root } = render();
    const toggle = root.querySelector<HTMLButtonElement>('[data-testid="pie-other-toggle"]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(root.querySelector('[data-testid="pie-members"]')).toBeNull();
    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const members = root.querySelectorAll('[data-testid="pie-members"] li');
    expect(members).toHaveLength(2);
    expect(members[0].textContent).toContain('Trasporti');
    expect(members[0].textContent).toContain('60,00');
    // Collapse again.
    toggle.click();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="pie-members"]')).toBeNull();
  });

  it('emits the selected slice from both the wedge and the legend', () => {
    const { fixture, root } = render();
    const emitted: string[] = [];
    fixture.componentInstance.select.subscribe((s) => emitted.push(s.id));

    root.querySelector('[data-testid="pie-slice"]')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    root.querySelectorAll<HTMLButtonElement>('[data-testid="pie-legend-item"]')[1].click();
    expect(emitted).toEqual(['1', '2']);
  });

  it('highlights the hovered slice (the active class)', () => {
    const { fixture, root } = render();
    const slice = root.querySelector('[data-testid="pie-slice"]')!;
    slice.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    fixture.detectChanges();
    expect(slice.getAttribute('class')).toContain('xm-pie__slice--active');
    // A different slice's hover does not keep the first active.
    const second = root.querySelectorAll('[data-testid="pie-slice"]')[1];
    second.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    fixture.detectChanges();
    expect(slice.getAttribute('class')).not.toContain('--active');
    expect(second.getAttribute('class')).toContain('--active');
  });

  it('carries the label and the slice count in the aria-label', () => {
    const { root } = render();
    expect(root.querySelector('[data-testid="pie-svg"]')?.getAttribute('aria-label')).toBe(
      'Spese mensili — 3 slices',
    );
  });

  it('falls back to plain decimals for a non-ISO currency', () => {
    const { fixture, root } = render();
    fixture.componentRef.setInput('currency', 'TEST');
    fixture.detectChanges();
    const item = root.querySelector('[data-testid="pie-legend-item"]');
    expect(item?.textContent).toContain('700,00');
    expect(item?.textContent).not.toContain('TEST');
  });

  it('shows the tooltip on legend keyboard focus too', () => {
    const { fixture, root } = render();
    const item = root.querySelector<HTMLButtonElement>('[data-testid="pie-legend-item"]')!;
    item.dispatchEvent(new FocusEvent('focus', { bubbles: false }));
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="pie-tooltip"]')?.textContent).toContain(
      'Alimentari',
    );
    item.dispatchEvent(new FocusEvent('blur', { bubbles: false }));
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="pie-tooltip"]')).toBeNull();
  });
});