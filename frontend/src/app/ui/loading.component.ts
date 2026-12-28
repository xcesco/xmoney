import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';

import { SettingsService } from '../core/settings.service';

/** The generic busy state: an indeterminate spinner plus a label. */
@Component({
  selector: 'xm-loading',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatProgressSpinnerModule],
  template: `
    <div class="xm-loading" data-testid="xm-loading" role="status">
      <mat-progress-spinner mode="indeterminate" diameter="28" />
      <span>{{ label() }}</span>
    </div>
  `,
  styleUrl: './loading.component.scss',
})
export class LoadingComponent {
  private readonly settings = inject(SettingsService);

  readonly label = computed(() => this.settings.t('common.loading'));
}