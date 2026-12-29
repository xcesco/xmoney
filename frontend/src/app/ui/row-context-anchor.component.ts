import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  ViewChild,
  inject,
  input,
} from '@angular/core';
import { MatMenu, MatMenuTrigger } from '@angular/material/menu';
import { Subscription, take } from 'rxjs';

import { CONTEXT_MENU_ENABLED } from '../core/platform';

/**
 * The registry slot of the currently-open row context menu (issue #39 /
 * D14): a module-level reference so a right-click on a second row closes
 * the first row's menu — one menu at a time, page-wide. The entry's
 * `close()` is the owning trigger's `closeMenu`; identity comparison
 * guards against a closing menu clobbering a newer owner.
 */
let openContext: { close: () => void } | null = null;

/**
 * Pointer anchor for a row's context menu (issue #39 / D14).
 *
 * The page binds `(contextmenu)` on its row and forwards the event here;
 * the anchor moves a zero-size, fixed-positioned span carrying the row's
 * `MatMenuTrigger` to the pointer and opens the menu — so the menu
 * appears **under the pointer**, never at the (far-away) actions cell,
 * and MatMenu/overlay keeps its viewport-edge flipping.
 *
 * Keyboard-originated `contextmenu` events (Shift+F10, the Menu key)
 * carry no coordinates: the anchor falls back to the target's
 * bottom-left. Dismissal (Escape / outside click / menuClosed) restores
 * focus to whatever was focused before the menu opened, and the module
 * registry guarantees a single open menu.
 *
 * The `CONTEXT_MENU_ENABLED` token (default `IS_DESKTOP`) gates the
 * whole component: on the web bundle `openAt` is a no-op that lets the
 * event bubble to the browser's native menu.
 */
@Component({
  selector: 'xm-row-context-anchor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatMenuTrigger],
  template: `<span
    #anchor
    class="ctx-anchor"
    aria-hidden="true"
    [matMenuTriggerFor]="menu()"
    #trigger="matMenuTrigger"
  ></span>`,
  styleUrl: './row-context-anchor.component.scss',
})
export class RowContextAnchorComponent implements OnDestroy {
  /** The row's `mat-menu` — shared with the row's icon-button trigger. */
  readonly menu = input.required<MatMenu>();

  private readonly enabled = inject(CONTEXT_MENU_ENABLED);

  @ViewChild('anchor') private readonly anchorRef?: ElementRef<HTMLElement>;
  @ViewChild('trigger') private readonly triggerRef?: MatMenuTrigger;

  private closedSub: Subscription | null = null;
  /** This anchor's slot in the module registry (null once closed). */
  private registryEntry: { close: () => void } | null = null;

  /**
   * Open the row menu at the pointer (or at the target's bottom-left for
   * coordinate-less keyboard-originated events). Consumes the event:
   * `preventDefault` suppresses the generic WebView2 menu and
   * `stopPropagation` keeps the shell's document-level listener from
   * double-handling it.
   */
  openAt(event: MouseEvent): void {
    if (!this.enabled) return;
    // Selected text keeps the native Copy menu — the same principle as
    // the shell rule's selection branch: the row menu is for the
    // no-selection case. The event bubbles unconsumed so the shell
    // rule answers it natively.
    if (window.getSelection()?.toString()) return;
    event.preventDefault();
    event.stopPropagation();
    const anchor = this.anchorRef?.nativeElement;
    const trigger = this.triggerRef;
    if (!anchor || !trigger) return;

    // One menu at a time: whoever holds the registry slot closes first.
    openContext?.close();

    let x = event.clientX;
    let y = event.clientY;
    if (x === 0 && y === 0) {
      const target = event.target instanceof HTMLElement ? event.target : anchor;
      const rect = target.getBoundingClientRect();
      x = rect.left;
      y = rect.bottom;
    }
    anchor.style.left = `${x}px`;
    anchor.style.top = `${y}px`;

    const active = document.activeElement;
    const previous =
      active instanceof HTMLElement && active !== document.body ? active : null;
    const entry = { close: () => trigger.closeMenu() };
    openContext = entry;
    this.registryEntry = entry;

    this.closedSub?.unsubscribe();
    this.closedSub = trigger.menuClosed.pipe(take(1)).subscribe(() => {
      if (openContext === entry) openContext = null;
      previous?.focus();
    });
    trigger.openMenu();
  }

  ngOnDestroy(): void {
    this.closedSub?.unsubscribe();
    if (openContext === this.registryEntry) openContext = null;
  }
}