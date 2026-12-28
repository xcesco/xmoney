import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { SettingsService } from '../core/settings.service';
import { regroup } from './format';
import { XmTone, toneFromSign } from './tone';

const LOCALES: Readonly<Record<'it' | 'en', string>> = { it: 'it-IT', en: 'en-GB' };

export type DeltaUnit = 'percent' | 'absolute';

/**
 * Shows a signed change (delta) with a direction arrow. `unit: 'percent'`
 * formats with the percent unit, `'absolute'` as a signed number; the tone
 * follows the sign unless overridden. No financial logic.
 */
@Component({
  selector: 'xm-delta',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="xm-delta" [attr.data-tone]="effectiveTone()" data-testid="xm-delta">
      <span class="material-symbols-outlined xm-delta__arrow" aria-hidden="true">{{ arrow() }}</span>
      <span>{{ formatted() }}</span>
    </span>
  `,
  styleUrl: './delta.component.scss',
})
export class DeltaComponent {
  private readonly settings = inject(SettingsService);

  readonly value = input.required<number>();
  readonly unit = input<DeltaUnit>('percent');
  readonly tone = input<XmTone | 'auto'>('auto');

  readonly arrow = computed(() => {
    const value = this.value();
    return value > 0 ? 'arrow_upward' : value < 0 ? 'arrow_downward' : 'remove';
  });

  readonly formatted = computed(() => {
    const locale = LOCALES[this.settings.language()];
    if (this.unit() === 'percent') {
      return regroup(
        new Intl.NumberFormat(locale, {
          style: 'unit',
          unit: 'percent',
          maximumFractionDigits: 1,
          useGrouping: true,
        }).format(this.value()),
        locale,
      );
    }
    return regroup(
      new Intl.NumberFormat(locale, {
        signDisplay: 'always',
        maximumFractionDigits: 2,
        useGrouping: true,
      }).format(this.value()),
      locale,
    );
  });

  readonly effectiveTone = computed<XmTone>(() => {
    const tone = this.tone();
    return tone === 'auto' ? toneFromSign(this.value()) : tone;
  });
}