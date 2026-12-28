import { HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';

import { AuthService } from './auth.service';

/**
 * Attaches `Authorization: Bearer <token>` to every API request
 * while a non-expired session exists (Task 013). When the gate is
 * disabled there is no session and the header is simply absent —
 * the backend ignores it, so one interceptor covers both modes.
 */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthService);
  const session = auth.session();
  if (session === null || session.expiresAt * 1000 <= Date.now()) {
    return next(req);
  }
  return next(req.clone({ setHeaders: { Authorization: `Bearer ${session.token}` } }));
};