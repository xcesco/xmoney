import { test, expect } from '@playwright/test';

/**
 * XMoney end-to-end import flows (issue #1) — synthetic data only:
 * the two generated fixtures `money_test.mny` (plain) and
 * `money_test_pw.mny` (password `money-test`), copied into the e2e
 * image at /fixtures by docker/tests/Dockerfile.
 *
 * Run with `scripts/e2e.sh`, which wipes the stateful volumes first:
 * every run starts from a clean install (the issue #1 acceptance
 * criterion) and the lineage assertions below are deterministic. The
 * suite runs after app.spec.ts (alphabetical file order, sequential
 * worker) on the same shared stack; the confirms below promote the
 * fixture-generated source for the rest of the run — no later test
 * asserts source-dependent figures.
 *
 * Selectors are `data-testid` attributes; the asserted strings are the
 * Italian defaults (a fresh browser context has no persisted language).
 */

const PASSWORD = process.env.XMONEY_AUTH_PASSWORD ?? '';

/** Bearer token from the beforeAll login (empty when auth is off). */
let token = '';
/** Session expiry in epoch seconds (the persisted shape's field). */
let expiresAt = 0;

test.beforeAll(async ({ request }) => {
  const status = await (await request.get('/api/v1/auth/status')).json();
  if (status.enabled && PASSWORD.trim()) {
    const login = await request.post('/api/v1/auth/login', {
      data: { password: PASSWORD },
    });
    expect(login.ok()).toBeTruthy();
    const body = await login.json();
    token = body.token;
    expiresAt = body.expires_at;
  }
});

test.beforeEach(async ({ page }) => {
  if (!token) return;
  // Seed the persisted session before the app boots — init scripts run
  // before any page script, on every navigation.
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key, value),
    ['xmoney.session', JSON.stringify({ token, expiresAt })],
  );
});

test.describe('Import (issue #1)', () => {
  test('previews the plain fixture, confirms through D11 and records the lineage', async ({
    page,
  }) => {
    await page.goto('/import');
    await expect(page.getByTestId('import-page')).toBeVisible();
    // A clean install has no recorded import yet.
    await expect(page.getByTestId('lineage-empty')).toBeVisible();

    await page.getByTestId('file-input').setInputFiles('/fixtures/money_test.mny');
    await expect(page.getByTestId('file-name')).toContainText('money_test.mny');
    await page.getByTestId('preview-button').click();

    // The preview card carries the fixture's real facts: 18 tables /
    // 51 rows, a V2000 JET4 file, unprotected, and the EUR balance of
    // the fixture dataset (Swiss apostrophe regrouping).
    await expect(page.getByTestId('preview-card')).toBeVisible();
    await expect(page.getByTestId('preview-format')).toContainText('JET4');
    await expect(page.getByTestId('preview-protected')).toHaveText('false');
    expect(Number(await page.getByTestId('preview-table-count').textContent())).toBe(18);
    expect(Number(await page.getByTestId('preview-row-count').textContent())).toBe(51);
    await expect(page.getByTestId('preview-balances')).toContainText('EUR');
    await expect(page.getByTestId('preview-balances')).toContainText("95'434,75");

    // D11 confirm: the dialog names the file; accepting runs the ETL
    // and promotes the generated source (no restart).
    await page.getByTestId('confirm-button').click();
    const dialog = page.getByTestId('confirm-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('money_test.mny');
    await dialog.getByTestId('confirm-accept').click();
    await expect(page.getByTestId('job-status')).toHaveAttribute('data-status', 'imported');
    await expect(
      page
        .locator('mat-snack-bar-container')
        .filter({ hasText: 'Importazione completata.' }),
    ).toBeVisible();

    // The lineage table lists the import by tag and file name.
    const row = page.getByTestId('lineage-table').locator('tr[data-lineage]').last();
    await expect(row).toContainText('money_test.mny');
  });

  test('flags the replay conflict and cancels the previewed job', async ({ page }) => {
    await page.goto('/import');
    await page.getByTestId('file-input').setInputFiles('/fixtures/money_test.mny');
    await page.getByTestId('preview-button').click();
    await expect(page.getByTestId('preview-card')).toBeVisible();

    // The same bytes were imported a moment ago: the conflict banner
    // names the recorded lineage (replay detection by fingerprint).
    const conflict = page.getByTestId('preview-conflict');
    await expect(conflict).toBeVisible();
    await expect(conflict).toContainText('File già importato');

    await page.getByTestId('cancel-job-button').click();
    await expect(page.getByTestId('job-status')).toHaveAttribute('data-status', 'cancelled');
    await expect(
      page.locator('mat-snack-bar-container').filter({ hasText: 'Job annullato.' }),
    ).toBeVisible();
  });

  test('previews the protected fixture — wrong password, then the right one — and confirms', async ({
    page,
  }) => {
    await page.goto('/import');
    await page.getByTestId('file-input').setInputFiles('/fixtures/money_test_pw.mny');
    await page.getByTestId('preview-button').click();

    // No password supplied: the helper's wrong_password 422s and the
    // page names it.
    await expect(page.getByTestId('import-error')).toContainText('Password errata');

    await page.getByTestId('password-input').fill('money-test');
    await page.getByTestId('preview-button').click();
    await expect(page.getByTestId('preview-card')).toBeVisible();
    await expect(page.getByTestId('preview-protected')).toHaveText('true');
    // Different bytes from the plain fixture (the password header
    // differs): no replay conflict.
    await expect(page.getByTestId('preview-conflict')).toBeHidden();

    await page.getByTestId('confirm-button').click();
    const dialog = page.getByTestId('confirm-dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByTestId('confirm-accept').click();
    await expect(page.getByTestId('job-status')).toHaveAttribute('data-status', 'imported');

    // Overlapping IDs: both fixtures carry the same source handles;
    // the lineage namespaces keep the two imports apart (two rows now,
    // each reconciling its own namespace). The list is ordered
    // newest-first (lineage_index DESC): the new import is the first.
    const rows = page.getByTestId('lineage-table').locator('tr[data-lineage]');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText('money_test_pw.mny');
  });
});