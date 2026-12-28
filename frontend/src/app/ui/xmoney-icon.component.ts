import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { MatTooltip } from '@angular/material/tooltip';

import {
  EntityIconsService,
  IconColorMode,
  IconSize,
} from '../core/entity-icons.service';

/**
 * The generic XMoney entity icon (Task 016): one component for the
 * whole `entity-icons` catalogue, addressed by **qualified semantic
 * ids** (`account:bank-account`, `transaction:transfer`, …) — never
 * by file paths.
 *
 * Distinct from `<xm-institution-icon>` (Task 015): a *logo*
 * identifies the bank/broker; this *pictogram* identifies the kind of
 * account, payment, instrument or operation. The two share the
 * rendering machinery (a CSS mask tinted with `background-color`),
 * which keeps one sizing/colouring model across the app.
 *
 * Colour modes:
 *   - `theme` (default) — `currentColor`: the icon takes the
 *     surrounding text colour, so light/dark/system themes and any
 *     tinted container work for free;
 *   - `semantic` — the catalogue's suggested colour;
 *   - `custom` — the caller's `color` (falling back to the
 *     suggestion, then to the theme colour).
 *
 * Unknown ids degrade to the catalogue fallback (`navigation:generic`)
 * — rendering never fails. Sizes are the standard scale
 * (16/20/24/32/48 px), emitted as design tokens.
 */
@Component({
  selector: 'xm-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatTooltip],
  host: {
    '[class.xm-icon--chip]': 'chip()',
  },
  template: `
    <span
      class="xm-icon"
      data-testid="xm-icon"
      [attr.data-size]="size()"
      [attr.role]="decorative() ? null : 'img'"
      [attr.aria-label]="decorative() ? null : accessibleLabel()"
      [attr.aria-hidden]="decorative() ? 'true' : null"
      [matTooltip]="tooltip()"
    >
      <span
        class="xm-icon__mask"
        [style.--xm-icon-mask]="maskUrl()"
        [style.background-color]="tint()"
      ></span>
    </span>
  `,
  styleUrl: './xmoney-icon.component.scss',
})
export class XMoneyIconComponent {
  private readonly icons = inject(EntityIconsService);

  /** Qualified catalogue id (e.g. `account:bank-account`); unknown → fallback. */
  readonly icon = input<string | null>(null);

  /** Standard size in pixels (design-token driven). */
  readonly size = input<IconSize>(24);

  /** Colouring mode; `theme` follows the surrounding text colour. */
  readonly colorMode = input<IconColorMode>('theme');

  /** Custom colour (used by `custom`; null → suggestion → theme). */
  readonly color = input<string | null>(null);

  /** Accessible label; null → the catalogue's Italian label. */
  readonly label = input<string | null>(null);

  /** `true` when a visible label next to the icon already describes it. */
  readonly decorative = input<boolean>(false);

  /**
   * `true` puts the glyph on a **white chip** (badge) background — the
   * user decision of 2026-12-26 («applica sfondo bianco ai glifi»): the
   * bare line-art glyphs washed out on the page surface, so the pages
   * that carry them ask for the chip. Same recipe as the institution
   * chip, so both icon paths match inside a row.
   */
  readonly chip = input<boolean>(false);

  /** Optional tooltip text. */
  readonly tooltip = input<string | null>(null);

  /** The resolved entry (fallback included — never null). */
  private readonly resolved = computed(() => this.icons.resolve(this.icon()));

  protected readonly accessibleLabel = computed(
    () => this.label() ?? this.resolved().labelIt,
  );

  /** The CSS `url(...)` value for the mask custom property. */
  protected readonly maskUrl = computed(() => `url('${this.icons.assetUrl(this.icon())}')`);

  /** Colour-mode precedence: custom → suggestion → theme (currentColor). */
  protected readonly tint = computed(() => {
    const mode = this.colorMode();
    if (mode === 'theme') return 'currentColor';
    const suggested = this.icons.suggestedColor(this.icon());
    if (mode === 'custom' && this.color()) return this.color() as string;
    return suggested ?? 'currentColor';
  });
}