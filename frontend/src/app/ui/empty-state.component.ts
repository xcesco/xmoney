import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * The generic "nothing here yet" state: icon, title, optional message and
 * an optional action supplied through the content slot.
 */
@Component({
  selector: 'xm-empty-state',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="xm-empty" data-testid="xm-empty-state">
      <span class="material-symbols-outlined xm-empty__icon" aria-hidden="true">{{ icon() }}</span>
      <h3 class="xm-empty__title">{{ title() }}</h3>
      @if (message()) {
        <p class="xm-empty__message">{{ message() }}</p>
      }
      <div class="xm-empty__action">
        <ng-content />
      </div>
    </div>
  `,
  styleUrl: './empty-state.component.scss',
})
export class EmptyStateComponent {
  readonly icon = input<string>('inbox');
  readonly title = input.required<string>();
  readonly message = input<string | null>(null);
}