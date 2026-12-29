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

// 13. EPIC #3 (T07): the synthetic seed for the dashboard screenshots
// — a held position (the real export's quantities are all zero, so a
// recorded position is the acceptance flow) plus a price path across
// the portfolio chart's default 6M window (185 days back → today): an
// uptrend with a mid-path dip, so the line has shape. Only synthetic
// figures ever reach the committed screenshots (the epic's rule).
// The owned DB is shared state: seed once (block 13), the later
// captures reuse the rows.
let SEEDED = null; // the security seedSynthetic held/recorded (13d's fallback)
async function seedSynthetic(page) {
  await page.request.post(`${BASE}/api/v1/owned/etl`, { headers: AUTH_HEADERS });
  const list = await page.request.get(`${BASE}/api/v1/owned/securities`, {
    headers: AUTH_HEADERS,
  });
  const securities = await list.json();
  const asOf = new Date().toISOString().slice(0, 10);
  const report = async () =>
    (
      await page.request.get(`${BASE}/api/v1/owned/holdings?as_of=${asOf}`, {
        headers: AUTH_HEADERS,
      })
    ).json();
  // Seed the path on every security whose holdings row carries a
  // ledger cost basis (comparable = value AND cost): the dashboard's
  // totals and the chart sum comparable positions only, so observations
  // on a cost-less row would never move the line. On a clean volume no
  // security has a cost (the source ledger's quantities are zero) and
  // the held walk below is the honest fallback; a held position from an
  // earlier suite run is reused (the e2e volume accumulates).
  const positions = (await report()).positions;
  const held = new Set(positions.map((p) => p.security_id));
  const comparableIds = [
    ...new Set(positions.filter((p) => p.cost !== null).map((p) => p.security_id)),
  ];
  let targets = comparableIds
    .map((id) => securities.find((candidate) => candidate.id === id))
    .filter((candidate) => candidate !== undefined);
  if (!targets.length) {
    let security = securities.find((candidate) => held.has(candidate.id)) ?? null;
    if (!security) {
      for (const candidate of securities) {
        await page.request.post(`${BASE}/api/v1/owned/positions`, {
          headers: AUTH_HEADERS,
          data: { security_id: candidate.id, quantity: 12.5 },
        });
        const after = await report();
        if (after.positions.some((p) => p.security_id === candidate.id)) {
          security = candidate;
          break;
        }
      }
    }
    if (!security) throw new Error('seed: no security produced a held position');
    targets = [security];
  }
  SEEDED = targets[0];
  const path = [
    [185, 16.4], [170, 17.25], [155, 16.8], [140, 18.1], [125, 19.35],
    [110, 18.7], [95, 20.1], [80, 21.45], [65, 20.8], [50, 22.3],
    [35, 23.15], [25, 22.6], [15, 23.9], [5, 24.75],
  ];
  for (const security of targets) {
    for (const [daysAgo, price] of path) {
      const date = new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
      await page.request.post(`${BASE}/api/v1/owned/price-observations`, {
        headers: AUTH_HEADERS,
        data: { security_id: security.id, date, price },
      });
    }
  }
  return SEEDED;
}

// 13. Portfolio — the EPIC #3 dashboard on the synthetic seed (light
// theme, desktop): summary cards, quote strip, the history chart
// (market value vs remaining invested cost, period pills) and the
// holdings table.
{
  const { context, page } = await newPage(browser, DESKTOP);
  await page.goto(`${BASE}/`);
  await seedSynthetic(page);
  await page.goto(`${BASE}/portfolio`);
  await page.waitForSelector('[data-testid="portfolio-line-chart"]', { timeout: 20000 });
  await shot(page, 'portfolio-light', { fullPage: true });
  await context.close();
}

// 13b. Portfolio — dark theme (the shared DB rows are already there).
{
  const { context, page } = await newPage(browser, DESKTOP, { dark: true });
  await page.goto(`${BASE}/portfolio`);
  await page.waitForSelector('[data-testid="portfolio-line-chart"]', { timeout: 20000 });
  await shot(page, 'portfolio-dark', { fullPage: true });
  await context.close();
}

// 13c. Portfolio — phone viewport (the scroll wrapper keeps the
// holdings table usable; the chart card stacks).
{
  const { context, page } = await newPage(browser, MOBILE);
  await page.goto(`${BASE}/portfolio`);
  await page.waitForSelector('[data-testid="holdings-table"]', { timeout: 20000 });
  await shot(page, 'portfolio-mobile', { fullPage: true });
  await context.close();
}

// 13d. Investments — the per-security price history chart on the
// synthetic observations. The section defaults to the first registered
// security, whose domain an old ETL row would stretch (the ticks crowd
// at the right edge): always select the seeded security, whose whole
// path is synthetic.
{
  const { context, page } = await newPage(browser, DESKTOP);
  await page.goto(`${BASE}/investments`);
  await page.waitForSelector(
    '[data-testid="history-line-chart"], [data-testid="history-empty"]',
    { timeout: 20000 },
  );
  await page.getByTestId('history-select').click();
  await page
    .locator('mat-option', { hasText: SEEDED ? SEEDED.name : '' })
    .first()
    .click();
  await page.waitForSelector('[data-testid="history-line-chart"]', { timeout: 20000 });
  // The history section sits below the portfolio tables on a desktop
  // viewport: bring it into the frame, or the capture is the top of
  // the page without the chart.
  await page.locator('[data-testid="history-chart"]').scrollIntoViewIfNeeded();
  await shot(page, 'investments-chart');
  await context.close();
}

await browser.close();