import { inject } from '@angular/core';
import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import { AuthService } from './auth.service';

/**
 * Route guard (Task 013): a non-expired session passes; with no
 * session the guard asks the backend whether the password gate is
 * enabled — disabled means the stack stays open (the pre-013
 * behaviour, and what the cargo tests exercise); enabled redirects
 * to `/login`.
 *
 * A failed status probe degrades to "enabled": a dead backend lands
 * on the login page, which reports the error itself.
 */
export const authGuard: CanActivateFn = async (): Promise<boolean | UrlTree> => {
  const auth = inject(AuthService);
  const router = inject(Router);
  if (auth.authenticated()) {
    return true;
  }
  let enabled = true;
  try {
    enabled = (await firstValueFrom(auth.status())).enabled;
  } catch {
    // Backend unreachable: assume the gate and show the login page.
    enabled = true;
  }
  return enabled ? router.createUrlTree(['/login']) : true;
};