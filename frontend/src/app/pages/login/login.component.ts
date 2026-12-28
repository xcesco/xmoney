import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import { MatError, MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { Router } from '@angular/router';

import { AuthService } from '../../core/auth.service';
import { SettingsService } from '../../core/settings.service';

/**
 * The password gate's login page (Task 013): one password field,
 * one button. The route is the only unguarded one; on success the
 * session is persisted (ADR-017 port) and the app navigates to the
 * dashboard.
 */
@Component({
  selector: 'app-login',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, MatButton, MatFormField, MatLabel, MatInput, MatError],
  template: `
    <section class="login-page" data-testid="login-page">
      <form class="login-card" data-testid="login-form">
        <span class="material-symbols-outlined brand-icon" aria-hidden="true">
          account_balance_wallet
        </span>
        <h1>{{ settings.t('app.title') }}</h1>
        <p class="subtitle">{{ settings.t('auth.subtitle') }}</p>

        <mat-form-field appearance="outline">
          <mat-label>{{ settings.t('auth.password') }}</mat-label>
          <input
            matInput
            data-testid="login-password"
            type="password"
            name="password"
            autocomplete="current-password"
            required
            [(ngModel)]="password"
            (keydown.enter)="submit()"
          />
          <mat-error>{{ settings.t('auth.invalid') }}</mat-error>
        </mat-form-field>

        <p class="error" data-testid="login-error" role="alert" [hidden]="!errorShown()">
          {{ settings.t('auth.invalid') }}
        </p>

        <!-- happy-dom does not fire implicit form submission on a
             submit-button click (Task 007 trap): drive it directly. -->
        <button
          mat-flat-button
          color="primary"
          type="button"
          data-testid="login-submit"
          [disabled]="busy() || password.trim() === ''"
          (click)="submit()"
        >
          {{ settings.t('auth.signIn') }}
        </button>
      </form>
    </section>
  `,
  styles: [
    `
      .login-page {
        display: flex;
        justify-content: center;
        align-items: flex-start;
        min-height: 70vh;
        padding: var(--xmoney-space-6, 32px) var(--xmoney-space-3);
      }
      .login-card {
        display: flex;
        flex-direction: column;
        gap: var(--xmoney-space-3);
        width: min(360px, 100%);
        padding: var(--xmoney-space-6, 32px);
        border: 1px solid var(--xmoney-border);
        border-radius: var(--xmoney-radius-md);
        background: var(--xmoney-surface);
      }
      .brand-icon {
        align-self: center;
        font-size: 40px;
      }
      h1 {
        margin: 0;
        text-align: center;
      }
      .subtitle {
        margin: 0;
        text-align: center;
        color: var(--xmoney-text-muted);
      }
      .error {
        margin: 0;
        color: var(--xmoney-negative);
      }
      mat-form-field {
        width: 100%;
      }
    `,
  ],
})
export class LoginComponent {
  protected readonly settings = inject(SettingsService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  private readonly _password = signal('');

  /**
   * The typed password. ngModel writes through this facade; the signal
   * backing it marks the OnPush view dirty so the submit button's
   * `[disabled]` binding re-evaluates (a plain field never does — the
   * vitest click test caught it, and zoneless CD would too).
   */
  get password(): string {
    return this._password();
  }
  set password(value: string) {
    this._password.set(value);
  }

  /** Guards double submissions while the login request is in flight. */
  protected readonly busy = signal(false);

  protected readonly errorShown = signal(false);

  protected submit(): void {
    if (this.busy() || this.password.trim() === '') {
      return;
    }
    this.busy.set(true);
    this.errorShown.set(false);
    this.auth.login(this.password).then((ok) => {
      this.busy.set(false);
      if (ok) {
        void this.router.navigate(['/']);
      } else {
        this.errorShown.set(true);
        this.password = '';
      }
    });
  }
}