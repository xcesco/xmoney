import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideAnimations } from '@angular/platform-browser/animations';
import { provideRouter, Router } from '@angular/router';

import { UI_STORAGE } from '../../core/ui-storage';
import { LoginComponent } from './login.component';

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

describe('LoginComponent', () => {
  let http: HttpTestingController;
  let storage: MemoryStorage;
  let navigate: ReturnType<typeof vi.spyOn>;

  function setup(): { root: HTMLElement; fixture: ReturnType<typeof TestBed.createComponent<LoginComponent>> } {
    storage = new MemoryStorage();
    TestBed.configureTestingModule({
      imports: [LoginComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideAnimations(),
        { provide: UI_STORAGE, useValue: storage },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    // Spy AND stub: the router has no '' route, so the real navigate()
    // would reject (NG04002) after the login test.
    navigate = vi
      .spyOn(TestBed.inject(Router), 'navigate')
      .mockImplementation(() => Promise.resolve(true));
    const fixture = TestBed.createComponent(LoginComponent);
    fixture.detectChanges();
    return { root: fixture.nativeElement as HTMLElement, fixture };
  }

  afterEach(() => http.verify());

  it('renders the password card', () => {
    const { root } = setup();
    expect(root.querySelector('[data-testid="login-form"]')).toBeTruthy();
    const input = root.querySelector('[data-testid="login-password"]') as HTMLInputElement;
    expect(input.type).toBe('password');
    // Empty password: the button stays disabled.
    const button = root.querySelector('[data-testid="login-submit"]') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it('shows the error on a wrong password and clears the field', async () => {
    const { root, fixture } = setup();
    // happy-dom + ngModel: drive the value through the component instance
    // (the house cast pattern), then re-render so the button enables.
    (fixture.componentInstance as unknown as { password: string }).password = 'nope';
    fixture.detectChanges();
    (root.querySelector('[data-testid="login-submit"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      http.expectOne('/api/v1/auth/login').flush(null, {
        status: 401,
        statusText: 'Unauthorized',
      });
    });
    fixture.detectChanges();
    const error = root.querySelector('[data-testid="login-error"]') as HTMLElement;
    expect(error.hidden).toBe(false);
    expect(error.textContent?.trim()).toBe('Password errata.');
    // The model→view write of ngModel lands a tick later.
    await vi.waitFor(() => {
      const input = root.querySelector(
        '[data-testid="login-password"]',
      ) as HTMLInputElement;
      expect(input.value).toBe('');
    });
    expect(navigate).not.toHaveBeenCalled();
  });

  it('navigates to the dashboard on success', async () => {
    const { root, fixture } = setup();
    (fixture.componentInstance as unknown as { password: string }).password = 's3cret';
    fixture.detectChanges();
    (root.querySelector('[data-testid="login-submit"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      http
        .expectOne('/api/v1/auth/login')
        .flush({ token: 'tok.abc', expires_at: Math.floor(Date.now() / 1000) + 3600 });
    });
    fixture.detectChanges();
    expect(navigate).toHaveBeenCalledWith(['/']);
    // The session reached storage (the persisted signal wrote back in an
    // effect — force the flush, ADR-017 family).
    TestBed.flushEffects();
    expect(storage.get('xmoney.session')).toContain('tok.abc');
  });
});