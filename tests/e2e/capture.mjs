// Screenshot capture for the Task 005–007 documentation (docs/ui-ux/screenshots/).
// Runs inside the e2e image: `docker compose --profile e2e run --rm
// -v "$PWD/docs/ui-ux/screenshots:/out" xmoney-e2e node capture.mjs`.
import { chromium } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8080';
const OUT = process.env.OUT_DIR ?? '/out';

// Task 013: when the stack carries a password, log in once and seed the
// persisted session into every context (the e2e specs do the same).
const PASSWORD = process.env.XMONEY_AUTH_PASSWORD ?? '';
let SESSION_INIT = null; // [key, value] for addInitScript, null when open
let AUTH_HEADERS = {};
if (PASSWORD.trim()) {
  try {
    const res = await fetch(`${BASE}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: PASSWORD }),
    });
    if (res.ok) {
      const { token, expires_at } = await res.json();
      SESSION_INIT = ['xmoney.session', JSON.stringify({ token, expiresAt: expires_at })];
      AUTH_HEADERS = { Authorization: `Bearer ${token}` };
    }
  } catch {
    // Open stack (or a booting backend): capture without a session.
  }
}

const DESKTOP = { width: 1440, height: 900 };
const GALLERY = { width: 1440, height: 6400 }; // the gallery is long; capture it whole
const MOBILE = { width: 390, height: 844 };

async function settle(page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
}

async function shot(page, name, options = {}) {
  await settle(page);
  await page.screenshot({ path: `${OUT}/${name}.png`, ...options });
  console.log(`captured ${name}.png`);
}

async function newPage(browser, viewport, { dark = false } = {}) {
  const context = await browser.newContext({ viewport });
  if (SESSION_INIT) {
    await context.addInitScript(
      ([key, value]) => localStorage.setItem(key, value),
      SESSION_INIT,
    );
  }
  if (dark) {
    await context.addInitScript(() => localStorage.setItem('xmoney.theme', 'dark'));
  }
  const page = await context.newPage();
  return { context, page };
}

const browser = await chromium.launch();

// 1. Shell — light theme (desktop).
{
  const { context, page } = await newPage(browser, DESKTOP);
  await page.goto(`${BASE}/`);
  await shot(page, 'shell-light');
  await context.close();
}

// 2. Shell — collapsed (icons-only) sidebar.
{
  const { context, page } = await newPage(browser, DESKTOP);
  await page.goto(`${BASE}/`);
  await page.getByTestId('sidebar-toggle').click();
  await page.waitForTimeout(500); // width transition
  await shot(page, 'shell-collapsed');
  await context.close();
}

// 3. Shell — dark theme.
{
  const { context, page } = await newPage(browser, DESKTOP, { dark: true });
  await page.goto(`${BASE}/`);
  await shot(page, 'shell-dark');
  await context.close();
}

// 4. UI gallery — dark theme (tall viewport: the gallery is long).
{
  const { context, page } = await newPage(browser, GALLERY, { dark: true });
  await page.goto(`${BASE}/ui-gallery`);
  await shot(page, 'gallery-dark');
  await context.close();
}

// 5. UI gallery — light theme.
{
  const { context, page } = await newPage(browser, GALLERY);
  await page.goto(`${BASE}/ui-gallery`);
  await shot(page, 'gallery-light');
  await context.close();
}

// 5b. UI gallery — the institution icons section (Task 015), light theme.
{
  const { context, page } = await newPage(browser, GALLERY);
  await page.goto(`${BASE}/ui-gallery`);
  await settle(page);
  const section = page.getByTestId('gallery-section-banks');
  await section.scrollIntoViewIfNeeded();
  await section.screenshot({ path: `${OUT}/gallery-banks.png` });
  console.log('captured gallery-banks.png');
  await context.close();
}

// 5c. UI gallery — the entity pictogram section (Task 016), light theme.
{
  const { context, page } = await newPage(browser, GALLERY);
  await page.goto(`${BASE}/ui-gallery`);
  await settle(page);
  const section = page.getByTestId('gallery-section-entities');
  await section.scrollIntoViewIfNeeded();
  await section.screenshot({ path: `${OUT}/gallery-entities.png` });
  console.log('captured gallery-entities.png');
  await context.close();
}

// 6. Shell — mobile viewport (closed drawer, then open).
{
  const { context, page } = await newPage(browser, MOBILE);
  await page.goto(`${BASE}/`);
  await shot(page, 'shell-mobile');
  await page.getByTestId('nav-toggle').click();
  await page.waitForTimeout(500);
  await shot(page, 'shell-mobile-nav');
  await context.close();
}

// 7. Accounts — list (light theme, desktop). The ETL is idempotent, so the
// migrated accounts are guaranteed to exist on a fresh volume.
{
  const { context, page } = await newPage(browser, DESKTOP);
  await page.goto(`${BASE}/`);
  await page.request.post(`${BASE}/api/v1/owned/etl`, { headers: AUTH_HEADERS });
  await page.goto(`${BASE}/accounts`);
  await page.waitForSelector('[data-testid="account-row"]');
  await shot(page, 'accounts-light');
  await context.close();
}

// 8. Accounts — create dialog (light theme).
{
  const { context, page } = await newPage(browser, DESKTOP);
  await page.goto(`${BASE}/accounts`);
  await page.waitForSelector('[data-testid="accounts-new"]');
  await page.getByTestId('accounts-new').click();
  await page.waitForSelector('[data-testid="account-dialog-title"]');
  await shot(page, 'accounts-dialog');
  await context.close();
}

// 9. Accounts — the generic confirmation dialog (close an account).
{
  const { context, page } = await newPage(browser, DESKTOP);
  await page.goto(`${BASE}/accounts`);
  await page.waitForSelector('[data-testid="account-close"]');
  await page.locator('[data-testid="account-close"]').first().click();
  await page.waitForSelector('[data-testid="confirm-dialog"]');
  await shot(page, 'accounts-confirm');
  await context.close();
}

// 10. Transactions — the register list (light theme, desktop).
{
  const { context, page } = await newPage(browser, DESKTOP);
  await page.goto(`${BASE}/`);
  await page.request.post(`${BASE}/api/v1/owned/etl`, { headers: AUTH_HEADERS });
  await page.goto(`${BASE}/transactions`);
  await page.waitForSelector('[data-testid="transaction-row"]');
  await shot(page, 'transactions-light');
  await context.close();
}

// 10b. Transactions — the register on a phone viewport (the layout the
// user feedback targeted: scroll wrapper, full-width account filter,
// memo sub-lines).
{
  const { context, page } = await newPage(browser, MOBILE);
  await page.goto(`${BASE}/transactions`);
  await page.waitForSelector('[data-testid="transaction-row"]');
  await shot(page, 'transactions-mobile');
  await context.close();
}

// 11. Transactions — the splits dialog (light theme).
{
  const { context, page } = await newPage(browser, DESKTOP);
  await page.goto(`${BASE}/transactions`);
  await page.waitForSelector('[data-testid="tx-actions"]');
  await page.locator('[data-testid="tx-actions"]').first().click();
  await page.waitForSelector('[data-testid="tx-splits"]');
  await page.locator('[data-testid="tx-splits"]').click();
  await page.waitForSelector('app-splits-dialog [data-testid="splits-context"]');
  await shot(page, 'transactions-splits');
  await context.close();
}

// 12. Transactions — the status-change confirmation (D11, light theme).
{
  const { context, page } = await newPage(browser, DESKTOP);
  await page.goto(`${BASE}/transactions`);
  await page.waitForSelector('[data-testid="tx-actions"]');
  await page.locator('[data-testid="tx-actions"]').first().click();
  await page.waitForSelector('[data-testid="tx-status-reconciled"]');
  // The row's current status is disabled: pick an enabled target.
  const reconciled = page.locator('[data-testid="tx-status-reconciled"]');
  const target = (await reconciled.isEnabled())
    ? reconciled
    : page.locator('[data-testid="tx-status-cleared"]');
  await target.click();
  await page.waitForSelector('[data-testid="confirm-dialog"]');
  await shot(page, 'transactions-confirm');
  await context.close();
}

await browser.close();