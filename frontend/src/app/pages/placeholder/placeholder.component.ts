import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { TranslationKey } from '../../core/i18n';
import { SettingsService } from '../../core/settings.service';
import { BadgeComponent } from '../../ui/badge.component';
import { EmptyStateComponent } from '../../ui/empty-state.component';

/** The feature sections served by the placeholder page (Tasks 006–012). */
export type PlaceholderSection =
  | 'accounts'
  | 'transactions'
  | 'investments'
  | 'schedule'
  | 'budget'
  | 'reports';

/**
 * Placeholder page for a feature section: the shell, i18n and design system
 * are in place; the actual content arrives with the section's task.
 */
@Component({
  selector: 'app-placeholder',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BadgeComponent, EmptyStateComponent],
  template: `
    <section class="page" data-testid="placeholder-page">
      <header class="page-header">
        <h1>{{ label() }}</h1>
        <xm-badge
          [label]="settings.t('placeholder.comingSoon')"
          icon="hourglass_top"
          tone="info"
          data-testid="placeholder-badge"
        />
      </header>
      <xm-empty-state
        icon="construction"
        [title]="label()"
        [message]="note()"
        data-testid="placeholder-empty"
      />
    </section>
  `,
  styleUrl: './placeholder.component.scss',
})
export class PlaceholderComponent {
  protected readonly settings = inject(SettingsService);

  /** Bound from the route's static `data.section` (component input binding). */
  readonly section = input.required<PlaceholderSection>();

  protected readonly label = computed(() =>
    this.settings.t(`placeholder.${this.section()}` as TranslationKey),
  );

  protected readonly note = computed(() =>
    this.settings.t(`placeholder.${this.section()}Note` as TranslationKey),
  );
}