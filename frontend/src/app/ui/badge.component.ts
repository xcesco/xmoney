import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { XmTone } from './tone';
import { XMoneyIconComponent } from './xmoney-icon.component';

/**
 * A status/label pill with a semantic tone. Generic: no financial logic —
 * later tasks decide *which* tone a fact gets.
 *
 * Two icon channels (Task 016): `iconId` is a qualified entity-catalogue
 * id rendered through `<xm-icon>` (semantic icons, themed with the badge
 * colour); `icon` remains a Material Symbols ligature for the generic
 * UI-kit glyphs. A badge never carries both.
 */
@Component({
  selector: 'xm-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [XMoneyIconComponent],
  template: `
    <span class="xm-badge" [attr.data-tone]="tone()" data-testid="xm-badge">
      @if (iconId()) {
        <xm-icon [icon]="iconId()" [size]="16" [decorative]="true" />
      } @else if (icon()) {
        <span class="material-symbols-outlined xm-badge__icon" aria-hidden="true">{{ icon() }}</span>
      }
      {{ label() }}
    </span>
  `,
  styleUrl: './badge.component.scss',
})
export class BadgeComponent {
  readonly label = input.required<string>();
  /** Qualified entity-icon id (e.g. `transaction:transfer`). */
  readonly iconId = input<string | null>(null);
  /** Material Symbols ligature (generic UI-kit glyphs). */
  readonly icon = input<string | null>(null);
  readonly tone = input<XmTone>('neutral');
}