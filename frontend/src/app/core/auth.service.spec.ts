import { HttpClient, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { AuthService, isSession } from './auth.service';
import { UI_STORAGE } from './ui-storage';

/** In-memory UiStorage (the port's test adapter). */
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

describe('AuthService', () => {
  let http: HttpTestingController;
  let storage: MemoryStorage;

  /**
   * Builds the TestBed. A `seed` writes to the storage BEFORE the first
   * AuthService injection (the port is read at field-init) — seeding an
   * already-assigned storage from the test body would miss the previous
   * test's instance.
   */
  function setup(seed?: string): AuthService {
    storage = new MemoryStorage();
    if (seed !== undefined) {
      storage.set('xmoney.session', seed);
    }
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([{ path: 'login', component: NullComponent }]),
        { provide: UI_STORAGE, useValue: storage },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    return TestBed.inject(AuthService);
  }

  /** Stub route target for logout()'s navigate. */
  @Component({ template: '' })
  class NullComponent {}

  afterEach(() => http.verify());

  it('treats a missing session as unauthenticated', () => {
    const auth = setup();
    expect(auth.session()).toBeNull();
    expect(auth.authenticated()).toBe(false);
  });

  it('reads a persisted session and treats a live expiry as authenticated', () => {
    const auth = setup(
      JSON.stringify({ token: 'tok', expiresAt: Math.floor(Date.now() / 1000) + 60 }),
    );
    expect(auth.authenticated()).toBe(true);
  });

  it('treats an expired persisted session as unauthenticated', () => {
    const auth = setup(
      JSON.stringify({ token: 'tok', expiresAt: Math.floor(Date.now() / 1000) - 60 }),
    );
    expect(auth.authenticated()).toBe(false);
  });

  it('falls back to null on a corrupt session entry', () => {
    const auth = setup('{"token": 7}');
    expect(auth.session()).toBeNull();
    expect(isSession({ token: 'a', expiresAt: 1 })).toBe(true);
    expect(isSession('nope')).toBe(false);
  });

  it('stores the issued token on a successful login', async () => {
    const auth = setup();
    const expires = Math.floor(Date.now() / 1000) + 3600;
    const promise = auth.login('s3cret');
    const req = http.expectOne('/api/v1/auth/login');
    expect(req.request.body).toEqual({ password: 's3cret' });
    req.flush({ token: 'tok.abc', expires_at: expires });
    await expect(promise).resolves.toBe(true);
    expect(auth.session()).toEqual({ token: 'tok.abc', expiresAt: expires });
    // The write-back runs in an effect — force the flush (ADR-017 family).
    TestBed.flushEffects();
    expect(storage.get('xmoney.session')).toContain('tok.abc');
  });

  it('resolves false on a wrong password (401)', async () => {
    const auth = setup();
    const promise = auth.login('nope');
    http
      .expectOne('/api/v1/auth/login')
      .flush(null, { status: 401, statusText: 'Unauthorized' });
    await expect(promise).resolves.toBe(false);
    expect(auth.session()).toBeNull();
  });

  it('caches the status probe and replays it', async () => {
    const auth = setup();
    const first = auth.status().subscribe((value) => expect(value.enabled).toBe(true));
    http.expectOne('/api/v1/auth/status').flush({ enabled: true });
    first.unsubscribe();
    // A second subscriber replays without a new request.
    const second = auth.status().subscribe((value) => expect(value.enabled).toBe(true));
    second.unsubscribe();
    http.verify();
  });

  it('logout drops the session from storage', () => {
    const auth = setup(
      JSON.stringify({ token: 'tok', expiresAt: Math.floor(Date.now() / 1000) + 60 }),
    );
    auth.logout();
    expect(auth.session()).toBeNull();
    TestBed.flushEffects();
    expect(storage.get('xmoney.session')).toBe('null');
  });
});