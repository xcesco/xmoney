import { provideHttpClient, withInterceptors } from '@angular/common/http';
import {
  ApplicationConfig,
  Provider,
  provideBrowserGlobalErrorListeners,
  provideZonelessChangeDetection,
} from '@angular/core';
import { provideAnimationsAsync } from '@angular/platform-browser/animations/async';
import { provideRouter, withComponentInputBinding } from '@angular/router';

import { routes } from './app.routes';
import { ApiService } from './core/api.service';
import { authInterceptor } from './core/auth.interceptor';
import { IS_DESKTOP } from './core/platform';
import { TauriApiService } from './core/tauri-api.service';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideZonelessChangeDetection(),
    provideRouter(routes, withComponentInputBinding()),
    provideHttpClient(withInterceptors([authInterceptor])),
    provideAnimationsAsync(),
    // Desktop transport swap (issue #2 — Strategy B): the `desktop`
    // build defines `__XMY_DESKTOP__`; every component keeps
    // injecting the concrete `ApiService`, which now speaks Tauri IPC
    // instead of HTTP. The web build registers nothing extra.
    ...(IS_DESKTOP
      ? ([{ provide: ApiService, useClass: TauriApiService }] as Provider[])
      : []),
  ],
};