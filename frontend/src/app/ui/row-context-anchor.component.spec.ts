import { Component, ViewChild } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { MatMenu, MatMenuItem } from '@angular/material/menu';

import { CONTEXT_MENU_ENABLED } from '../core/platform';
import { RowContextAnchorComponent } from './row-context-anchor.component';

/**
 * Issue #39 (D14): the pointer anchor behind the row context menus.
 * The host carries two anchors + two menus so the single-open registry
 * and the focus restoration are observable; the `CONTEXT_MENU_ENABLED`
 * token gate mirrors the web/desktop split (the vitest default is the
 * web side — `IS_DESKTOP` false — these specs override it to true).
 */
@Component({
  imports: [RowContextAnchorComponent, MatMenu, MatMenuItem],
  template: `
    <xm-row-context-anchor #first [menu]="menuA" />
    <xm-row-context-anchor #second [menu]="menuB" />
    <mat-menu #menuA="matMenu">
      <button mat-menu-item data-testid="item-a">Alpha</button>
    </mat-menu>
    <mat-menu #menuB="matMenu">
      <button mat-menu-item data-testid="item-b">Beta</button>
    </mat-menu>
  `,
})
class HostComponent {
  @ViewChild('first') first!: RowContextAnchorComponent;
  @ViewChild('second') second!: RowContextAnchorComponent;
}

function setup(enabled = true): ComponentFixture<HostComponent> {
  TestBed.configureTestingModule({
    imports: [HostComponent],
    providers: [
      provideZonelessChangeDetection(),
      { provide: CONTEXT_MENU_ENABLED, useValue: enabled },
    ],
  });
  const fixture = TestBed.createComponent(HostComponent);
  fixture.detectChanges();
  return fixture;
}

/** Dispatches a real `contextmenu` at `el` (so `event.target` is set)
 *  and forwards it to the anchor exactly like a page row binding does. */
function fireContext(
  anchor: RowContextAnchorComponent,
  x: number,
  y: number,
  target?: HTMLElement,
): MouseEvent {
  const el = target ?? document.body;
  const event = new MouseEvent('contextmenu', {
    clientX: x,
    clientY: y,
    bubbles: true,
    cancelable: true,
  });
  el.addEventListener('contextmenu', (candidate) => anchor.openAt(candidate), {
    once: true,
  });
  el.dispatchEvent(event);
  return event;
}

function anchorSpan(fixture: ComponentFixture<HostComponent>): HTMLElement {
  return fixture.nativeElement.querySelector('.ctx-anchor') as HTMLElement;
}

describe('RowContextAnchorComponent (issue #39)', () => {
  it('moves the anchor to the pointer, consumes the event and opens the menu', async () => {
    const fixture = setup();
    const docSpy = vi.fn();
    document.addEventListener('contextmenu', docSpy);

    const event = fireContext(fixture.componentInstance.first, 120, 80);

    expect(event.defaultPrevented).toBe(true);
    // stopPropagation: the shell's document-level rule never sees it.
    expect(docSpy).not.toHaveBeenCalled();
    const span = anchorSpan(fixture);
    expect(span.style.left).toBe('120px');
    expect(span.style.top).toBe('80px');
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="item-a"]')).toBeTruthy();
      expect(document.querySelector('[data-testid="item-b"]')).toBeNull();
    });
    document.removeEventListener('contextmenu', docSpy);
  });

  it('anchors under the target for coordinate-less keyboard events', async () => {
    const fixture = setup();
    const target = document.createElement('div');
    document.body.appendChild(target);
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({
      left: 30,
      top: 40,
      right: 130,
      bottom: 70,
      width: 100,
      height: 30,
      x: 30,
      y: 40,
      toJSON: () => ({}),
    } as DOMRect);

    fireContext(fixture.componentInstance.first, 0, 0, target);

    const span = anchorSpan(fixture);
    expect(span.style.left).toBe('30px');
    // The keyboard fallback anchors at the target's bottom-left.
    expect(span.style.top).toBe('70px');
    target.remove();
  });

  it('keeps one menu open page-wide and restores focus on dismiss', async () => {
    const fixture = setup();
    const prior = document.createElement('button');
    prior.textContent = 'prior';
    document.body.appendChild(prior);
    prior.focus();
    expect(document.activeElement).toBe(prior);

    fireContext(fixture.componentInstance.first, 10, 10);
    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="item-a"]')).toBeTruthy(),
    );

    // Right-clicking a second row closes the first row's menu.
    fireContext(fixture.componentInstance.second, 20, 20);
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="item-b"]')).toBeTruthy();
      expect(document.querySelector('[data-testid="item-a"]')).toBeNull();
    });

    // Escape dismisses the open menu and focus returns to the prior one.
    const panel = document.querySelector('.mat-mdc-menu-panel') as HTMLElement;
    // Material's menu switches on `keyCode` (ESCAPE = 27), not `key`:
    // a constructor-built KeyboardEvent leaves keyCode at 0 otherwise.
    panel.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }),
    );
    await vi.waitFor(() => expect(document.activeElement).toBe(prior));
    await vi.waitFor(() =>
      expect(document.querySelector('.mat-mdc-menu-panel')).toBeNull(),
    );
    prior.remove();
  });

  it('re-anchors an already-open menu to the new pointer position', async () => {
    const fixture = setup();
    const anchor = fixture.componentInstance.first;

    fireContext(anchor, 120, 80);
    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="item-a"]')).toBeTruthy(),
    );
    fireContext(anchor, 200, 90);

    const span = anchorSpan(fixture);
    expect(span.style.left).toBe('200px');
    expect(span.style.top).toBe('90px');
    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="item-a"]')).toBeTruthy(),
    );
  });

  it('lets selected text keep the native menu (no row menu)', () => {
    const fixture = setup();
    const target = document.createElement('div');
    target.textContent = 'selected row text';
    document.body.appendChild(target);
    const selection = window.getSelection();
    selection?.selectAllChildren(target);
    const docSpy = vi.fn();
    document.addEventListener('contextmenu', docSpy);

    const event = fireContext(fixture.componentInstance.first, 40, 50, target);

    // Not consumed: the shell rule's selection branch answers natively
    // (copy), and the row menu never opens.
    expect(event.defaultPrevented).toBe(false);
    expect(docSpy).toHaveBeenCalled();
    expect(document.querySelector('[data-testid="item-a"]')).toBeNull();

    selection?.removeAllRanges();
    target.remove();
    document.removeEventListener('contextmenu', docSpy);
  });

  it('stays inert when the token is off (the web bundle)', () => {
    const fixture = setup(false);
    const docSpy = vi.fn();
    document.addEventListener('contextmenu', docSpy);

    const event = fireContext(fixture.componentInstance.first, 10, 10);

    // No consume: the event bubbles to the shell rule / the browser menu.
    expect(event.defaultPrevented).toBe(false);
    expect(docSpy).toHaveBeenCalled();
    // The menu never opened (its content is lazy — not in the DOM).
    expect(document.querySelector('[data-testid="item-a"]')).toBeNull();
    document.removeEventListener('contextmenu', docSpy);
  });
});