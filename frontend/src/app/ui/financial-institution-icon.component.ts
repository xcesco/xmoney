import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { MatTooltip } from '@angular/material/tooltip';

import {
  FinancialInstitution,
  FinancialInstitutionsService,
  InstitutionIconMode,
} from '../core/financial-institutions.service';

/**
 * Renders a financial-institution logo (Task 015) in one of three modes:
 *
 * - `original` — the coloured logo as an `<img>` (never recoloured);
 * - `monochrome` — the black adaptation used as a **CSS mask**, tinted
 *   with `color` → the catalogue's `suggestedColor` → the text token;
 * - `compact` — the generic monogram, same mask machinery, meant for
 *   dense lists (wordmarks are illegible at small sizes).
 *
 * Unknown institutions (and cash accounts) degrade to the generic bank
 * pictogram — absence of a specific logo never blocks the view. The
 * institution **name** stays available next to the icon: colour is never
 * the only identifier.
 */
@Component({
  selector: 'xm-institution-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatTooltip],
  template: `
    @if (mode() === 'original') {
      <img
        class="inst-logo"
        data-testid="xm-institution-icon"
        [src]="assetUrl()"
        [alt]="decorative() ? '' : label()"
        [style.height.px]="size()"
        [matTooltip]="tooltip()"
      />
    } @else {
      <span
        class="inst-chip"
        data-testid="xm-institution-icon"
        role="img"
        [attr.aria-label]="decorative() ? null : label()"
        [attr.aria-hidden]="decorative() ? 'true' : null"
        [style.width.px]="size()"
        [style.height.px]="size()"
        [matTooltip]="tooltip()"
      >
        <span
          class="inst-mask"
          [style.--inst-mask]="maskUrl()"
          [style.background-color]="tint()"
        ></span>
      </span>
    }
  `,
  styleUrl: './financial-institution-icon.component.scss',
})
export class FinancialInstitutionIconComponent {
  private readonly institutions = inject(FinancialInstitutionsService);

  /** Raw label (id, name or alias) from the data — resolved centrally. */
  readonly institution = input<string | null>(null);

  /** Rendering mode; `compact` is the dense-list default. */
  readonly mode = input<InstitutionIconMode>('compact');

  /** Icon box size in pixels. */
  readonly size = input<number>(20);

  /** Custom tint (hex). `null` → suggested colour → text token. */
  readonly color = input<string | null>(null);

  /** Optional tooltip text (e.g. the full institution name). */
  readonly tooltip = input<string | null>(null);

  /** `true` when the name is already visible next to the icon. */
  readonly decorative = input<boolean>(false);

  protected readonly resolved = computed<FinancialInstitution | null>(() =>
    this.institutions.lookup(this.institution()),
  );

  protected readonly label = computed(
    () => this.resolved()?.name ?? this.institution() ?? '',
  );

  protected readonly assetUrl = computed(() =>
    this.institutions.iconUrl(this.resolved(), this.mode()),
  );

  /** The CSS `url(...)` value for the mask custom property. */
  protected readonly maskUrl = computed(() => `url('${this.assetUrl()}')`);

  /** Custom colour → catalogue suggestion → theme text token. */
  protected readonly tint = computed(
    () => this.color() ?? this.institutions.suggestedColor(this.resolved()) ?? 'var(--xmoney-text)',
  );
}