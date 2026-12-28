import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { SettingsService } from '../core/settings.service';
import { regroup } from './format';
import { XmTone, toneFromSign } from './tone';

const LOCALES: Readonly<Record<'it' | 'en', string>> = { it: 'it-IT', en: 'en-GB' };

/**
 * Formats a monetary amount with `Intl.NumberFormat` (locale from the
 * application language) and colours it by sign. Purely presentational:
 * `null` renders an em dash, `tone: 'auto'` derives positive/negative.
 * A `null`/empty currency renders a plain decimal (no invented symbol) —
 * used by the owned accounts whose currency may be unset.
 */
@Component({
  selector: 'xm-amount',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="xm-amount" [attr.data-tone]="effectiveTone()" data-testid="xm-amount">
      {{ formatted() }}
    </span>
  `,
  styleUrl: './amount.component.scss',
})
export class AmountComponent {
  private readonly settings = inject(SettingsService);

  readonly value = input<number | null>(null);
  readonly currency = input<string | null>('EUR');
  readonly tone = input<XmTone | 'auto'>('auto');

  readonly formatted = computed(() => {
    const value = this.value();
    if (value === null) return '—';
    const locale = LOCALES[this.settings.language()];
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
        // A non-ISO code (e.g. a 4-character Money custom code like the
        // fixture's 'TEST') throws a RangeError — fall back to the plain
        // decimal instead of breaking the whole computed.
      }
    }
    // No currency (or an unusable code): decimal only — never attach an
    // invented symbol.
    return regroup(
      new Intl.NumberFormat(locale, {
        style: 'decimal',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
        // it-IT's CLDR pattern skips the separator for 4-digit integers
        // ("7392,68" instead of "7'392,68"); force grouping everywhere.
        // Boolean true — the 'always' enum is not in the TS lib target.
        useGrouping: true,
      }).format(value),
      locale,
    );
  });

  readonly effectiveTone = computed<XmTone>(() => {
    const tone = this.tone();
    return tone === 'auto' ? toneFromSign(this.value()) : tone;
  });
}