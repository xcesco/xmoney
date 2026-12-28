import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject } from '@angular/core';
import { Router } from '@angular/router';
import { Observable, of, shareReplay } from 'rxjs';

import { IS_DESKTOP } from './platform';
import { UiPreferencesService } from './ui-preferences.service';

/** The persisted session record (JSON under `xmoney.session`). */
export interface Session {
  /** The stateless backend session token. */
  token: string;
  /** Expiry, Unix epoch **seconds** (the backend's clock). */
  expiresAt: number;
}

/** `GET /api/v1/auth/status` payload. */
export interface AuthStatus {
  /** Whether the password gate is enabled on this deployment. */
  enabled: boolean;
}

/** Type guard for the persisted session (the preferences validator). */
export function isSession(value: unknown): value is Session {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Session).token === 'string' &&
    typeof (value as Session).expiresAt === 'number'
  );
}

/**
 * Single-user session authentication (Task 013 — ADR-024).
 *
 * The backend issues a stateless HMAC session token when
 * `XMONEY_AUTH_PASSWORD` is configured; this service owns the
 * client side: the token is persisted through the [[UiStorage]] port
 * (ADR-017's `persistedSignal`, key `xmoney.session`), attached to
 * every request by the auth interceptor, and dropped on logout.
 *
 * When the gate is disabled (`/auth/status` → `enabled: false`) the
 * service never asks for a password — the stack stays open exactly
 * like before Task 013.
 *
 * **Desktop edition (issue #2)**: XMoney runs under the local OS
 * user, so there is no gate to probe — `status()` answers
 * `enabled: false` without a request, `login()` resolves `true`
 * (the guard lets every route through) and `logout()` is a no-op
 * (the shell's logout button is gated on `authenticated()` and
 * stays hidden). No HTTP login probe, no hardcoded credentials.
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly preferences = inject(UiPreferencesService);

  /** The persisted session (null until login). */
  private readonly sessionSignal = this.preferences.persistedSignal<Session | null>(
    'xmoney.session',
    null,
    { validate: isSession },
  );

  /** Read-only view of the session. */
  readonly session = this.sessionSignal.asReadonly();

  /**
   * Whether a non-expired session exists. The expiry check uses the
   * client clock against the backend's epoch seconds; a skewed clock
   * only shortens/lengthens the session slightly.
   */
  readonly authenticated = computed(() => {
    const session = this.sessionSignal();
    return session !== null && session.expiresAt * 1000 > Date.now();
  });

  /**
   * Cached `GET /api/v1/auth/status`: one request per page load,
   * replayed to every guard/navigation. A failed probe degrades to
   * "enabled" so a dead backend still lands on the login page
   * (which reports the error itself).
   */
  private status$: Observable<AuthStatus> | null = null;

  /** Observes the authentication mode (shared, cached). */
  status(): Observable<AuthStatus> {
    if (IS_DESKTOP) {
      // The desktop edition has no gate: answer locally, no request.
      return of({ enabled: false });
    }
    this.status$ ??= this.http
      .get<AuthStatus>('/api/v1/auth/status')
      .pipe(shareReplay(1));
    return this.status$;
  }

  /**
   * Verifies the password against the backend and persists the
   * issued token. Resolves `false` on a wrong password (the caller
   * shows the error); the thrown-network case propagates.
   */
  login(password: string): Promise<boolean> {
    if (IS_DESKTOP) {
      // No password to verify: the OS session is the credential.
      return Promise.resolve(true);
    }
    return new Promise((resolve, reject) => {
      this.http
        .post<{ token: string; expires_at: number }>('/api/v1/auth/login', { password })
        .subscribe({
          next: ({ token, expires_at }) => {
            this.sessionSignal.set({ token, expiresAt: expires_at });
            resolve(true);
          },
          error: (error) => {
            // 401 = wrong password; anything else is a failure.
            if (error?.status === 401) {
              resolve(false);
            } else {
              reject(error);
            }
          },
        });
    });
  }

  /** Drops the session and shows the login page (no-op on desktop). */
  logout(): void {
    if (IS_DESKTOP) {
      return;
    }
    this.sessionSignal.set(null);
    void this.router.navigate(['/login']);
  }
}