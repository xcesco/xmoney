import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import {
  ActivatedRouteSnapshot,
  provideRouter,
  RouterStateSnapshot,
  UrlTree,
} from '@angular/router';

import { authGuard } from './auth.guard';
import { UI_STORAGE } from './ui-storage';

class MemoryStorage {
  private readonly map = new Map<string, string>();
  get(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  set(key: string, value: string): void {
    this.map.set(key, value);
  }
  remove(key: string): void {
    this.map.delete(key);
  }
}

function runGuard(): Promise<boolean | UrlTree> {
  const route = {} as ActivatedRouteSnapshot;
  const state = {} as RouterStateSnapshot;
  return TestBed.runInInjectionContext(() =>
    Promise.resolve(authGuard(route, state)),
  ) as Promise<boolean | UrlTree>;
}

function setup(): { storage: MemoryStorage; http: HttpTestingController } {
  const storage = new MemoryStorage();
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideRouter([]),
      { provide: UI_STORAGE, useValue: storage },
    ],
  });
  return { storage, http: TestBed.inject(HttpTestingController) };
}

describe('authGuard', () => {
  it('passes with a live session', async () => {
    const { storage, http } = setup();
    storage.set(
      'xmoney.session',
      JSON.stringify({ token: 'tok', expiresAt: Math.floor(Date.now() / 1000) + 60 }),
    );
    await expect(runGuard()).resolves.toBe(true);
    http.verify(); // The session short-circuits the status probe.
  });

  it('redirects to /login when the gate is enabled', async () => {
    setup();
    const guard = runGuard();
    TestBed.inject(HttpTestingController)
      .expectOne('/api/v1/auth/status')
      .flush({ enabled: true });
    const result = await guard;
    expect(result).toBeInstanceOf(UrlTree);
    expect((result as UrlTree).toString()).toBe('/login');
  });

  it('lets everything through when the gate is disabled', async () => {
    setup();
    const guard = runGuard();
    TestBed.inject(HttpTestingController)
      .expectOne('/api/v1/auth/status')
      .flush({ enabled: false });
    await expect(guard).resolves.toBe(true);
  });

  it('assumes the gate when the status probe fails', async () => {
    setup();
    const guard = runGuard();
    TestBed.inject(HttpTestingController)
      .expectOne('/api/v1/auth/status')
      .flush(null, { status: 500, statusText: 'Server Error' });
    const result = await guard;
    expect(result).toBeInstanceOf(UrlTree);
    expect((result as UrlTree).toString()).toBe('/login');
  });
});