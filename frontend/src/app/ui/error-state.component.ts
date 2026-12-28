import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import { MatButton } from '@angular/material/button';

import { SettingsService } from '../core/settings.service';

/**
 * The generic failure state: icon, title, message and a retry action that
 * emits `retry` — the component owns no recovery logic.
 */
@Component({
  selector: 'xm-error-state',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButton],
  template: `
    <div class="xm-error" data-testid="xm-error-state" role="alert">
      <span class="material-symbols-outlined xm-error__icon" aria-hidden="true">error</span>
      <h3 class="xm-error__title">{{ title() }}</h3>
      <p class="xm-error__message">{{ message() }}</p>
      <button mat-stroked-button type="button" data-testid="xm-error-retry" (click)="retry.emit()">
        <span class="material-symbols-outlined" aria-hidden="true">refresh</span>
        {{ retryLabel() }}
      </button>
    </div>
  `,
  styleUrl: './error-state.component.scss',
})
export class ErrorStateComponent {
  private readonly settings = inject(SettingsService);

  readonly title = input.required<string>();
  readonly message = input.required<string>();
  readonly retry = output<void>();

  readonly retryLabel = computed(() => this.settings.t('common.retry'));
}