import { test, expect, type Locator, type Page } from '@playwright/test';

/**
 * XMoney end-to-end flows (Tasks 001–005):
 * 1. the SPA loads and the Dashboard shows backend/database status;
 * 2. the Database Explorer finds a table, shows its schema and pages records;
 * 3. Settings switch language and theme mode (light/dark/system);
 * 4. the application shell navigates, collapses, adapts to mobile and
 *    renders the UI gallery without console errors (Task 005);
 * 5. the nginx reverse proxy serves the API on the same origin;
 * 6. the typed domain endpoints (accounts/transactions/transfers) answer
 *    through the proxy with computed balances and resolved names;
 * 7. the XMoney-owned database snapshot (schema version, migrations,
 *    row counts) answers through the proxy;
 * 8. the Task 004 ETL runs through the proxy (POST /owned/etl), reports
 *    `ok`, and the snapshot then reflects the migrated source;
 * 9. the Task 006 accounts page groups, filters and mutates accounts;
 * 10. the Task 007 transaction register filters, pages, changes the
 *     clearing status (through the confirmation dialog) and manages
 *     splits;
 * 11. the Task 008 categories & payees page expands its tree, filters,
 *     creates, hides (with the persisted toggle) and deletes through
 *     the confirmation dialog, and shows the read-only SIC mappings;
 * 12. the Task 009 reports page (restructured by issue #18) renders
 *     its report catalog — the annual result, the account balances and
 *     the best-effort portfolio behind named entries — with deep
 *     links, named favorites (saved/reopened/removed across restarts)
 *     and the dashboard's financial card linking to it.
 * * 13. the Task 010 schedule page backfills the source's recurring
 *     families, pauses/resumes rules, records and skips due dates,
 *     receives the register's `?recurrenceFrom=` deep link and
 *     projects the cash flow of one account.
 * * 14. the Task 013 password gate: the login page guards the app,
 *     wrong/correct passwords behave, and the shell logs out.
 * * 15. the Task 014 backup card: the settings page runs an owned-
 *     database backup and restores it through the D11 confirm.
 * * 16. the EPIC #3 portfolio dashboard (T05): the cost-weighted
 *     summary, the quote strip (offline-safe), the holdings table
 *     with expandable detail (registry identity, lots, transaction
 *     history), search/filters, the persisted view preferences and
 *     the manual refresh outcome.
 * * 17. the EPIC #3 history charts (T06): the portfolio trend chart
 *     (persisted period switch, account scope, table twin) and the
 *     investments price chart (gaps note, table twin).
 * * 18. the issue #39 context menu (web scoping): right-click over
 *     register rows leaves the browser menu in charge and the
 *     icon-button row menus are unaffected (the desktop edition's
 *     XMoney menus are covered by vitest + the installed-app
 *     checklist in D14 — the e2e stack serves the web bundle).
 *
 * Selectors are `data-testid` attributes so the suite is language-agnostic.
 *
 * Task 013 auth: when the stack carries `XMONEY_AUTH_PASSWORD` the
 * suite logs in once (beforeAll) and seeds the persisted session into
 * localStorage before every page boots (addInitScript); the raw
 * `page.request` calls carry the bearer token via `authHeaders()`.
 * With a blank password the stack is open and the auth tests skip.
 */

const PASSWORD = process.env.XMONEY_AUTH_PASSWORD ?? '';

/**
 * Issue #2's CI runs on a clean checkout **without** the personal
 * `data/money.sqlite` bind (the database holds personal financial
 * data — never committed); `scripts/e2e.sh` substitutes the committed
 * fixture source and sets this flag. The handful of tests that pin
 * real-database facts (tree names, record counts, bank logos) adapt
 * to the fixture's tidy tree; everything else is identical.
 */
const REAL_SOURCE = process.env.XMY_E2E_SOURCE !== 'fixture';

/** Bearer token from the beforeAll login (empty when auth is off). */
let token = '';
/** Session expiry in epoch seconds (the persisted shape's field). */
let expiresAt = 0;

/** Options carrying the bearer token for the raw request calls. */
const authHeaders = () => (token ? { headers: { Authorization: `Bearer ${token}` } } : {});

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

test.describe('Dashboard', () => {
  test('shows backend and database status', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('overview-page')).toBeVisible();
    await expect(page.getByTestId('backend-status')).toContainText(/ok/i);
    await expect(page.getByTestId('db-integrity')).toContainText(/ok/i);
    // Table count is a positive integer (60 in the real database).
    const tableCount = Number(await page.getByTestId('db-table-count').textContent());
    expect(tableCount).toBeGreaterThan(0);
    const size = await page.getByTestId('db-size').textContent();
    expect(size).toMatch(/\d/);
  });

  test('marks favorite accounts and shows them on the dashboard (issue #14)', async ({
    page,
  }) => {
    // The Dashboard describe runs FIRST on a wiped volume: the owned
    // database has no accounts until the ETL runs (every other
    // describe seeds it in its own beforeEach).
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();
    await page.goto('/accounts');
    // The e2e volume accumulates every run's accounts: act on the first
    // row and read its name from the same row.
    const firstRow = page.locator('[data-testid="account-row"]').first();
    await expect(firstRow).toBeVisible();
    const name = (await firstRow.locator('.account-name__text').textContent())!.trim();

    await firstRow.locator('[data-testid="account-favorite"]').click();
    await expect(firstRow.locator('[data-testid="account-favorite"]')).toHaveClass(
      /is-favorite/,
    );
    // The write-back effect lags a frame: poll the persisted selection
    // (shape-based — the row carries no id attribute).
    await expect
      .poll(async () => {
        const raw = await page.evaluate(() =>
          localStorage.getItem('home.favoriteAccounts'),
        );
        return raw !== null && JSON.parse(raw).length === 1;
      })
      .toBe(true);

    await page.goto('/dashboard');
    const row = page
      .getByTestId('favorite-accounts-card')
      .getByTestId('favorite-account-row');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(name);
    // A formatted balance (digits) in the account currency.
    await expect(row).toContainText(/\d/);
    // The row opens the account register.
    await row.click();
    await expect(page).toHaveURL(/\/transactions\?account=\d+/);

    // Unmark: the dashboard goes back to the pick prompt.
    await page.goto('/accounts');
    await page
      .locator('[data-testid="account-row"]')
      .first()
      .locator('[data-testid="account-favorite"]')
      .click();
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('home.favoriteAccounts')))
      .toBe('[]');
    await page.goto('/dashboard');
    await expect(page.getByTestId('favorites-empty')).toBeVisible();
    await expect(
      page.getByTestId('favorite-accounts-card').getByTestId('favorite-account-row'),
    ).toHaveCount(0);
  });

  test('frequent operations card shortcuts and customizes (issue #13)', async ({
    page,
  }) => {
    // The Dashboard describe runs FIRST on a wiped volume: seed the ETL
    // like every other describe (the card itself is source-independent).
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();
    await page.goto('/dashboard');
    await expect(page.getByTestId('quick-action-row')).toHaveCount(4);
    // The spending-report row deep-links the catalog entry.
    await expect(
      page.locator('[data-testid="quick-action-row"][data-action="spending-report"]'),
    ).toHaveAttribute('href', /report=spending-category/);
    // The record row opens the register with the entry dialog already
    // open (?new=1 auto-open) — the shortcut never posts by itself.
    await page
      .locator('[data-testid="quick-action-row"][data-action="record-transaction"]')
      .click();
    await expect(page).toHaveURL(/\/transactions\?new=1/);
    await expect(page.getByTestId('transaction-dialog-title')).toBeVisible();
    await page.getByTestId('dialog-cancel').click();
    await expect(page.getByTestId('transaction-dialog-title')).toBeHidden();
    // Customize: uncheck one shortcut, save — the card drops to three
    // rows and the choice survives a reload.
    await page.goto('/dashboard');
    await page.getByTestId('quick-actions-customize').click();
    await expect(page.getByTestId('quick-actions-dialog-title')).toBeVisible();
    await page.locator('mat-checkbox[data-action="record-transaction"] input').click();
    await page.getByTestId('quick-actions-save').click();
    await expect(page.getByTestId('quick-action-row')).toHaveCount(3);
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('home.quickActions')))
      .toBe('["reconcile-account","scheduled-payments","spending-report"]');
    await page.reload();
    await expect(page.getByTestId('quick-action-row')).toHaveCount(3);
  });

  test('reminders card groups pending occurrences and deep-links the schedule (issue #15)', async ({
    page,
  }) => {
    // Seed the ETL like the other Dashboard tests (the card reads the
    // scheduler's own occurrences; the real source's TRN families
    // backfill recurrences, so pending due dates exist).
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();
    await page.goto('/dashboard');
    await expect(page.getByTestId('reminders-card')).toBeVisible();
    // Wait the card's own request out (it has its loading state).
    await expect(page.getByTestId('reminders-loading')).toBeHidden();
    const empty = page.getByTestId('reminders-empty');
    const groups = page.getByTestId('reminder-group');
    if (await empty.isVisible()) {
      expect(await groups.count()).toBe(0);
    } else {
      // Shape-based: at least one group, every group heading carries
      // its explicit count, and rows deep-link the schedule AT the
      // occurrence (the highlight contract, asserted on arrival).
      expect(await groups.count()).toBeGreaterThan(0);
      await expect(groups.first().locator('.reminder-group__title')).toContainText(/\(\d+\)/);
      const row = page.getByTestId('reminder-row').first();
      const href = await row.getAttribute('href');
      expect(href).toMatch(/\/schedule\?occurrence=\d+/);
      await row.click();
      await expect(page).toHaveURL(/\/schedule\?occurrence=\d+/);
      const occId = href!.match(/occurrence=(\d+)/)![1];
      await expect(
        page.locator(`[data-testid="schedule-occurrence-row"][data-id="${occId}"]`),
      ).toHaveClass(/occurrence-row--linked/);
    }
    // The full-schedule link is always on the card.
    await page.goto('/dashboard');
    await expect(page.getByTestId('reminders-loading')).toBeHidden();
    await expect(page.getByTestId('reminders-schedule')).toHaveAttribute('href', '/schedule');
  });

  test('position card values the ledger and reconciles the chart (issue #16)', async ({
    page,
  }) => {
    // Seed the ETL like the other Dashboard tests (the card values
    // EVERY account — favorites never scope it).
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();
    await page.goto('/dashboard');
    await expect(page.getByTestId('position-card')).toBeVisible();
    // Wait the card's own requests out (it has its loading state).
    await expect(page.getByTestId('position-loading')).toBeHidden();
    // Shape-based (the e2e volume accumulates; both sources seed the
    // ledger): the headline figures or the honest empty state.
    const empty = page.getByTestId('position-empty');
    if (await empty.isVisible()) {
      expect(await page.getByTestId('position-chart').count()).toBe(0);
    } else {
      await expect(page.getByTestId('position-assets')).toContainText(/\d/);
      await expect(page.getByTestId('position-liabilities')).toContainText(/\d/);
      await expect(page.getByTestId('position-net')).toContainText(/\d/);
      const asOf = (await page.getByTestId('position-asof').textContent())!.trim();
      expect(asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      // The chart (or its honest empty note) renders on the card.
      const chart = page.getByTestId('position-chart');
      await expect(chart).toBeVisible();
      await expect(
        chart.locator('[data-testid="chart-svg"], [data-testid="chart-empty"]'),
      ).toBeVisible();
      // Reconciliation: the chart's table twin's most recent point IS
      // the displayed total — the month-end grid caps its last bar at
      // `to` = today = the snapshot's as_of (same engine, same
      // null-currency formatting idiom → identical strings).
      await chart.locator('[data-testid="chart-view-toggle"]').click();
      const cell = (
        await chart.locator('[data-testid="chart-table"] tbody tr').last().locator('td').textContent()
      )!.trim();
      const net = (await page.getByTestId('position-net').textContent())!.trim();
      expect(cell).toBe(net);
    }
    // The deep link to the full report is always on the card.
    await expect(page.getByTestId('position-report')).toHaveAttribute(
      'href',
      /\/reports\?report=net-worth/,
    );
    // The minimum Windows window: no horizontal page scrolling (the
    // #17 responsiveness clause).
    await page.setViewportSize({ width: 900, height: 600 });
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      )
      .toBe(true);
  });
});

test.describe('Database Explorer', () => {
  test('searches, opens a table and pages records', async ({ page }) => {
    await page.goto('/explorer');
    await expect(page.getByTestId('explorer-page')).toBeVisible();

    // The table list is loaded and searchable ('TRN' matches TRN, TRN_XFER,
    // TRN_SPLIT, views v_TRN/v_TRN_XFER, ... in the real database).
    await expect(page.getByTestId('table-list')).toBeVisible();
    await page.getByTestId('table-search').fill('TRN');
    await expect(page.getByTestId('table-item').first()).toBeVisible();
    expect(await page.getByTestId('table-item').count()).toBeGreaterThan(1);
    // Narrow it down and open the transfers table:
    await page.getByTestId('table-search').fill('TRN_XFER');
    await page.getByTestId('table-item').first().click();

    // Schema panel shows columns and the primary/foreign key info.
    await expect(page.getByTestId('table-detail')).toBeVisible();
    await expect(page.getByTestId('column-row').first()).toBeVisible();

    // Records table with pagination.
    await expect(page.getByTestId('records-table')).toBeVisible();
    const total = await page.getByTestId('records-total').textContent();
    expect(Number(total)).toBeGreaterThan(0);
    const nextButton = page.getByTestId('records-next');
    if (await nextButton.isEnabled()) {
      await nextButton.click();
      await expect(page.getByTestId('records-page-indicator')).toContainText('2');
    }

    // Sorting by a column works.
    await page.getByTestId('column-sort-button').first().click();
    await expect(page.getByTestId('records-table')).toBeVisible();
  });
});

test.describe('Settings', () => {
  test('switches language and theme', async ({ page }) => {
    await page.goto('/settings');
    await expect(page.getByTestId('settings-page')).toBeVisible();

    // Language switch (it <-> en): the app title/subtitle changes.
    const languageSelect = page.getByTestId('language-select');
    await expect(languageSelect).toBeVisible();
    await languageSelect.selectOption('en');
    await expect(page.getByTestId('settings-version')).toBeVisible();
    await languageSelect.selectOption('it');

    // Theme mode: the radio group drives the root dark-theme class.
    // (Click the native input: the mat-radio-button host has a dead zone
    // between the circle and the label.)
    await expect(page.getByTestId('theme-mode-group')).toBeVisible();
    await page.getByTestId('theme-mode-dark').locator('input').click();
    await expect(page.locator('html')).toHaveClass(/dark-theme/);
    await page.getByTestId('theme-mode-light').locator('input').click();
    await expect(page.locator('html')).not.toHaveClass(/dark-theme/);
    await page.getByTestId('theme-mode-system').locator('input').click();
    await expect(page.getByTestId('theme-mode-system').locator('input')).toBeChecked();
  });

  test('backs up and restores the owned database (Task 014)', async ({ page }) => {
    await page.goto('/settings');
    await expect(page.getByTestId('backup-card')).toBeVisible();

    // The backup volume persists across runs and prunes at
    // XMONEY_BACKUP_KEEP (default 10): once the volume hits the cap a
    // new backup replaces the oldest instead of growing the list, so
    // the row count is not a reliable signal — poll the newest row's
    // name instead (timestamp names sort newest-first). A fresh volume
    // has an empty list: prevNewest is then null and the poll below
    // waits for the first row to appear.
    const rows = page.locator('[data-testid="backup-list"] .backup-row');
    const prevNewest =
      (await rows.count()) > 0 ? await rows.first().getAttribute('data-name') : null;
    await page.getByTestId('backup-run').click();
    // Signal write-back and the list re-render lag a frame: poll.
    await expect
      .poll(async () => rows.first().getAttribute('data-name'), {
        timeout: 10_000,
      })
      .not.toBe(prevNewest);

    // The newest row is the one just created (names are timestamps):
    // restore it through the D11 confirm.
    const newest = rows.first();
    const name = await newest.getAttribute('data-name');
    expect(name).toMatch(/^xmoney-\d{8}-\d{6}\.sqlite$/);
    expect(name).not.toBe(prevNewest);
    await newest.getByTestId('backup-restore').click();
    const dialog = page.getByTestId('confirm-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(name!);
    await dialog.getByTestId('confirm-accept').click();
    // The restore replaces the database in place: the snackbar confirms
    // and the list survives (the backup itself is not consumed). The
    // «Backup creato.» snackbar may still be exiting — filter by text
    // instead of a bare container locator (strict mode).
    await expect(
      page
        .locator('mat-snack-bar-container')
        .filter({ hasText: 'Database ripristinato.' }),
    ).toBeVisible();
    // The restore does not consume the backup: the newest row survives
    // the reload with the same name.
    await expect
      .poll(async () => rows.first().getAttribute('data-name'), {
        timeout: 10_000,
      })
      .toBe(name);
  });
});

test.describe('Shell (Task 005)', () => {
  test('navigates through the sidebar and reaches the accounts section', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('sidebar')).toBeVisible();
    await expect(page.getByTestId('shell-content')).toBeVisible();
    // 9 main sections (EPIC #3 T05 added the portfolio dashboard) +
    // import (issue #1) + categories (Task 008) + explorer; the
    // gallery *link* is dev-only (the route always exists), so the
    // production sidebar carries 12 items.
    await expect(page.locator('a.nav-item')).toHaveCount(12);

    await page.locator('a[href="/accounts"]').first().click();
    await expect(page).toHaveURL(/\/accounts$/);
    // Task 006: the accounts page replaced the placeholder.
    await expect(page.getByTestId('accounts-new')).toBeVisible();
    // The breadcrumb names the current section.
    await expect(page.locator('.shell-crumbs')).toContainText('Conti');
  });

  test('collapses the sidebar to icons-only and restores it', async ({ page }) => {
    await page.goto('/');
    const toggle = page.getByTestId('sidebar-toggle');
    await expect(toggle).toBeVisible();
    const sidebar = page.getByTestId('sidebar');
    const expandedWidth = (await sidebar.boundingBox())?.width ?? 0;
    await toggle.click();
    await expect(page.locator('.shell')).toHaveClass(/is-collapsed/);
    await expect(page.locator('.nav-label').first()).toBeHidden();
    // The rail stays visible as icons-only: narrower than the extended
    // sidebar, icons still rendered (a fully closed drawer would fail this).
    await expect(sidebar).toBeVisible();
    const collapsedWidth = (await sidebar.boundingBox())?.width ?? 0;
    expect(collapsedWidth).toBeLessThan(expandedWidth / 2);
    await expect(sidebar.locator('.nav-icon').first()).toBeVisible();
    await toggle.click();
    await expect(page.locator('.shell')).not.toHaveClass(/is-collapsed/);
    await expect(page.locator('.nav-label').first()).toBeVisible();
  });

  test('uses the overlay drawer on a phone viewport', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    const toggle = page.getByTestId('nav-toggle');
    await expect(toggle).toBeVisible();
    await expect(page.locator('.nav-item').first()).toBeHidden();
    await toggle.click();
    await expect(page.locator('.nav-item').first()).toBeVisible();
    // Navigating closes the overlay drawer automatically.
    await page.locator('a[href="/reports"]').first().click();
    await expect(page).toHaveURL(/\/reports$/);
    await expect(page.locator('.nav-item').first()).toBeHidden();
  });

  test('cycles the theme from the top bar and via the settings menu', async ({ page }) => {
    await page.goto('/');
    const cycle = page.getByTestId('theme-cycle');
    await expect(cycle).toBeVisible();
    // system → light → dark
    await cycle.click();
    await cycle.click();
    await expect(page.locator('html')).toHaveClass(/dark-theme/);
    // dark → system (headless Chromium reports a light OS preference).
    await cycle.click();
    await expect(page.locator('html')).not.toHaveClass(/dark-theme/);

    await page.getByTestId('settings-menu-trigger').click();
    await expect(page.getByTestId('menu-theme-dark')).toBeVisible();
    await page.getByTestId('menu-theme-dark').click();
    await expect(page.locator('html')).toHaveClass(/dark-theme/);
  });

  test('renders the UI gallery with its components', async ({ page }) => {
    await page.goto('/ui-gallery');
    await expect(page.getByTestId('gallery-page')).toBeVisible();
    await expect(page.getByTestId('gallery-section-palette')).toBeVisible();
    await expect(page.getByTestId('gallery-section-amounts')).toBeVisible();

    // Dialog and snackbar provisions.
    await page.getByTestId('gallery-open-dialog').click();
    await expect(page.getByTestId('gallery-dialog-title')).toBeVisible();
    await page.getByTestId('dialog-cancel').click();
    await page.getByTestId('gallery-show-snackbar').click();
    await expect(page.locator('.mdc-snackbar, mat-snack-bar-container').first()).toBeVisible();
  });

  test('shows the institution icons section with modes, size, colour and fallback', async ({
    page,
  }) => {
    await page.goto('/ui-gallery');
    const section = page.getByTestId('gallery-section-banks');
    await expect(section).toBeVisible();

    // Every catalogue entry + the fallback cell, each with its name.
    const cells = page.getByTestId('gallery-banks-grid').locator('.bank-cell');
    await expect(cells).toHaveCount(24); // 23 institutions + 1 fallback
    await expect(cells.first()).toContainText('Poste Italiane');
    await expect(cells.last()).toContainText('Istituto fuori catalogo');

    // Mode switch: compact renders the mask chip, original the <img>.
    await section.getByTestId('gallery-banks-mode').locator('input[value="original"]').click();
    await expect(
      page.getByTestId('gallery-banks-grid').locator('img[data-testid="xm-institution-icon"]').first(),
    ).toBeVisible();
    await section.getByTestId('gallery-banks-mode').locator('input[value="compact"]').click();
    await expect(
      page
        .getByTestId('gallery-banks-grid')
        .locator('span[data-testid="xm-institution-icon"] .inst-mask')
        .first(),
    ).toBeVisible();

    // Fallback: an unknown institution still renders the generic pictogram.
    const maskValue = await cells
      .last()
      .locator('.inst-mask')
      .evaluate((el) => getComputedStyle(el).getPropertyValue('--inst-mask'));
    expect(maskValue).toContain('generic-bank.svg');
  });

  test('shows the entity pictogram section with filters, modes, size and combos', async ({
    page,
  }) => {
    await page.goto('/ui-gallery');
    const section = page.getByTestId('gallery-section-entities');
    await expect(section).toBeVisible();

    // Every catalogue entry, each with its label and technical id.
    const cells = page.getByTestId('gallery-entities-grid').locator('[data-testid="entity-cell"]');
    await expect(cells).toHaveCount(136);
    const first = cells.first();
    await expect(first).toContainText('Conto corrente');
    await expect(first.locator('code')).toHaveText('account:bank-account');

    // Group filter narrows the grid (payment has 12 entries).
    await section.getByTestId('gallery-entities-group').selectOption('payment');
    await expect(cells).toHaveCount(12);
    await section.getByTestId('gallery-entities-group').selectOption('all');

    // Search matches id, key, label and aliases (case-insensitive).
    await section.getByTestId('gallery-entities-search').fill('DIVIDENDO');
    await expect(cells).toHaveCount(1);
    await expect(cells.first()).toContainText('transaction:dividend');
    await section.getByTestId('gallery-entities-search').fill('');

    // Semantic mode paints with the catalogue suggestion (#34D399 →
    // rgb(52, 211, 153)); the re-render lags a frame, so poll.
    await section.getByTestId('gallery-entities-mode').locator('input[value="semantic"]').click();
    const dividendMask = cells.filter({ hasText: 'transaction:dividend' }).locator('.xm-icon__mask');
    await expect
      .poll(async () =>
        dividendMask.evaluate((el) => getComputedStyle(el).backgroundColor).catch(() => ''),
      )
      .toBe('rgb(52, 211, 153)');

    // Size control drives the token-driven data attribute.
    await section.getByTestId('gallery-entities-size').selectOption('48');
    await expect(
      page.getByTestId('gallery-entities-grid').locator('.xm-icon').first(),
    ).toHaveAttribute('data-size', '48');

    // Logo + pictogram combinations (institution logo beside entity icon).
    const combos = page.getByTestId('gallery-entities-combos').locator('[data-testid="entity-combo"]');
    await expect(combos).toHaveCount(4);
    await expect(combos.first()).toBeVisible();
  });

  test('loads every section without console errors', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('pageerror', (error) => errors.push(error.message));

    for (const path of ['/', '/accounts', '/transactions', '/explorer', '/settings', '/ui-gallery']) {
      await page.goto(path);
      await expect(page.getByTestId('shell-content')).toBeVisible();
    }
    expect(errors).toEqual([]);
  });
});

test.describe('Reverse proxy', () => {
  test('serves the API on the same origin as the SPA', async ({ page }) => {
    await page.goto('/');
    const response = await page.request.get('/api/v1/health', authHeaders());
    expect(response.ok()).toBeTruthy();
    const body = await response.json();
    expect(body.status).toBe('ok');

    const schemaResponse = await page.request.get('/api/v1/database/info', authHeaders());
    expect(schemaResponse.ok()).toBeTruthy();
    const info = await schemaResponse.json();
    expect(info.read_only).toBe(true);
    expect(info.integrity).toBe('ok');
  });

  test('serves Swagger UI', async ({ page }) => {
    const response = await page.request.get('/swagger-ui/', authHeaders());
    expect(response.ok()).toBeTruthy();
    expect(response.headers()['content-type']).toContain('text/html');
  });
});

test.describe('Domain (Task 002)', () => {
  test('serves typed domain entities through the proxy', async ({ page }) => {
    await page.goto('/');

    // Accounts carry computed balances (numbers, never null).
    const accountsResponse = await page.request.get('/api/v1/domain/accounts', authHeaders());
    expect(accountsResponse.ok()).toBeTruthy();
    const accounts = await accountsResponse.json();
    expect(Array.isArray(accounts)).toBe(true);
    expect(accounts.length).toBeGreaterThan(0);
    for (const account of accounts.slice(0, 5)) {
      expect(typeof account.balance).toBe('number');
      expect(typeof account.name).toBe('string');
    }

    // Transactions page: bounded by the requested limit, names resolved.
    const txResponse = await page.request.get('/api/v1/domain/transactions?limit=5', authHeaders());
    expect(txResponse.ok()).toBeTruthy();
    const txPage = await txResponse.json();
    expect(txPage.total).toBeGreaterThan(0);
    expect(txPage.transactions.length).toBeLessThanOrEqual(5);
    for (const tx of txPage.transactions) {
      expect(typeof tx.account_name).toBe('string');
      expect(typeof tx.amount).toBe('number');
    }

    // Transfers: pairs with both legs resolved.
    const transferResponse = await page.request.get('/api/v1/domain/transfers?limit=5', authHeaders());
    expect(transferResponse.ok()).toBeTruthy();
    const transferPage = await transferResponse.json();
    expect(transferPage.total).toBeGreaterThan(0);
    for (const pair of transferPage.transfers) {
      expect(typeof pair.from.account_name).toBe('string');
      expect(typeof pair.to.account_name).toBe('string');
    }
  });
});

test.describe('Owned database (Task 003) + ETL (Task 004)', () => {
  test('serves the owned-database snapshot through the proxy', async ({ page }) => {
    await page.goto('/');

    const response = await page.request.get('/api/v1/owned/info', authHeaders());
    expect(response.ok()).toBeTruthy();
    const body = await response.json();

    // Migrated through the write-path schema (Tasks 006/007), the
    // per-account icon columns (Task 016 follow-up), the
    // categories/payees/SIC schema (Task 008), the recurrence family
    // (Task 010), the budgets write path (Task 011), the investments
    // family (Task 012), the currencies write path (issue #1), the
    // import lineage (issue #1), the market-data listings (issue #7),
    // the securities write path (issue #38), the category groups
    // (issue #28), the classifications (issue #30), the account
    // details (issue #21) and the one-off overrides (issue #34), all
    // migrations recorded.
    expect(body.schema_version).toBe(16);
    expect(body.migrations).toHaveLength(16);
    expect(body.migrations[0].name).toBe('0001_init');
    expect(body.migrations[1].name).toBe('0002_accounts_write');
    expect(body.migrations[2].name).toBe('0003_transaction_status');
    expect(body.migrations[3].name).toBe('0004_account_icons');
    expect(body.migrations[4].name).toBe('0005_categories_payees');
    expect(body.migrations[5].name).toBe('0006_recurrences');
    expect(body.migrations[6].name).toBe('0007_budgets_write');
    expect(body.migrations[7].name).toBe('0008_investments');
    expect(body.migrations[8].name).toBe('0009_currencies_write');
    expect(body.migrations[9].name).toBe('0010_import_lineage');
    expect(body.migrations[10].name).toBe('0011_market_data');
    expect(body.migrations[11].name).toBe('0012_securities_write');
    expect(body.migrations[12].name).toBe('0013_category_groups');
    expect(body.migrations[13].name).toBe('0014_classifications');
    expect(body.migrations[14].name).toBe('0015_account_details');
    expect(body.migrations[15].name).toBe('0016_one_off_overrides');
    for (const migration of body.migrations) {
      expect(typeof migration.applied_at).toBe('string');
    }

    // The domain tables exist.
    const names = body.tables.map((t: { name: string }) => t.name);
    for (const table of ['accounts', 'transactions', 'transfers', 'budgets']) {
      expect(names).toContain(table);
    }
    // Task 010: the recurrence family is part of the owned schema.
    for (const table of ['recurrences', 'recurrence_occurrences']) {
      expect(names).toContain(table);
    }
    // Task 012: the investment family is part of the owned schema.
    for (const table of ['securities', 'positions', 'price_observations']) {
      expect(names).toContain(table);
    }
  });

  test('runs the ETL through the proxy and reconciles the source', async ({ page }) => {
    await page.goto('/');

    // The ETL is idempotent — safe to run against a live stack.
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();
    const report = await etl.json();
    expect(report.ok).toBe(true);
    expect(typeof report.ran_at).toBe('string');
    // Sixteen families, in FK order, with row counts (Task 008 added
    // `sic_codes` between payees and accounts; Task 012 splices the
    // investment family between accounts and transactions; issue #28
    // splices `category_groups` between currencies and categories —
    // groups are the parents of the category tree; issue #30 splices
    // `classifications`/`classification_items` right after the groups
    // (the dimensions are the parents of the item tree); Task 010
    // appends the `recurrences` backfill as the last family (outside
    // the FK order — it only reads `transactions`, never writes it).
    expect(report.migrated).toHaveLength(18);
    expect(report.migrated[0].table).toBe('currencies');
    expect(report.migrated[1].table).toBe('category_groups');
    expect(report.migrated[2].table).toBe('classifications');
    expect(report.migrated[3].table).toBe('classification_items');
    expect(report.migrated[6].table).toBe('sic_codes');
    expect(report.migrated[8].table).toBe('securities');
    expect(report.migrated[16].table).toBe('budget_items');
    expect(report.migrated[17].table).toBe('recurrences');
    for (const m of report.migrated) {
      expect(typeof m.table).toBe('string');
      // Issue #30: the REAL source carries zero dimension rows (its
      // single CT row is the degenerate hct = 0 «Categoria») — the
      // honest count is 0, so the strict pin only applies elsewhere.
      if (m.table === 'classifications' || m.table === 'classification_items') continue;
      expect(m.rows).toBeGreaterThan(0);
    }
    // Reconciliation checks exist and all passed.
    expect(report.checks.length).toBeGreaterThan(0);
    for (const c of report.checks) {
      expect(c.ok).toBe(true);
    }

    // The snapshot now reflects the migrated source (the real database
    // holds 12,988 transactions; assert > 0 so the suite stays honest
    // against any source).
    const info = await (await page.request.get('/api/v1/owned/info', authHeaders())).json();
    const transactions = info.tables.find(
      (t: { name: string }) => t.name === 'transactions',
    );
    expect(transactions.rows).toBeGreaterThan(0);
  });
});

test.describe('Accounts (Task 006)', () => {
  test('groups migrated accounts by kind with currency subtotals', async ({ page }) => {
    await page.goto('/');
    // Idempotent ETL: guarantees the owned accounts exist even on a fresh
    // volume.
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/accounts');
    await expect(page.getByTestId('account-group').first()).toBeVisible();
    await expect(page.getByTestId('account-row').first()).toBeVisible();
    await expect(page.getByTestId('currency-subtotal').first()).toBeVisible();

    // Task 015 — institution icons: known banks render their logo, the
    // rest the generic pictogram; every icon is decorative (the name is
    // rendered next to it).
    const icons = page.locator('[data-testid="xm-institution-icon"]');
    await expect(icons.first()).toBeVisible();
    await expect(icons.first()).toHaveAttribute('aria-hidden', 'true');
    const masks = await page
      .locator('.inst-mask')
      .evaluateAll((elements) =>
        elements.map((element) => getComputedStyle(element).getPropertyValue('--inst-mask')),
      );
    expect(masks.some((mask) => mask.includes('generic-bank.svg'))).toBe(true);
    // The real database's institutions (Fineco & co) match the bank
    // registry; the fixture's «Banca di Test» falls back to generic.
    if (REAL_SOURCE) {
      expect(masks.some((mask) => !mask.includes('generic-bank.svg'))).toBe(true);
    }
  });

  test('filters rows by the search box', async ({ page }) => {
    await page.goto('/accounts');
    await expect(page.getByTestId('account-row').first()).toBeVisible();

    const search = page.getByTestId('accounts-search');
    await search.fill('e2e-niente-match');
    await expect(page.getByTestId('account-row')).toHaveCount(0);

    await search.fill('');
    await expect(page.getByTestId('account-row').first()).toBeVisible();
  });

  test('opens the pre-filtered register from an account row', async ({ page }) => {
    await page.goto('/accounts');
    await expect(page.getByTestId('account-row').first()).toBeVisible();

    const row = page.getByTestId('account-row').first();
    const accountName = (await row.locator('.account-name__text').textContent())!.trim();
    expect(accountName.length).toBeGreaterThan(0);

    await row.getByTestId('account-transactions').click();
    await expect(page).toHaveURL(/\/transactions\?account=\d+/);

    // The sidebar highlight must follow a programmatic navigation
    // (routerLinkActive went stale under zoneless change detection).
    await expect(page.locator('.nav-item.active')).toHaveAttribute('href', '/transactions');

    // The register loads with the account filter seeded from the query
    // param: the toolbar select shows the account and the rows follow.
    const accountSelect = page.getByTestId('filter-account');
    await expect(accountSelect).toContainText(accountName);
    const rows = page.getByTestId('transaction-row');
    await expect
      .poll(
        async () => {
          const count = await rows.count();
          if (count === 0) return true;
          return (await rows.first().textContent())!.includes(accountName);
        },
        { timeout: 15_000 },
      )
      .toBe(true);
  });

  test('creates an account through the dialog, then closes and reopens it', async ({ page }) => {
    await page.goto('/accounts');
    const name = 'E2E Test Conta';

    await page.getByTestId('accounts-new').click();
    await expect(page.getByTestId('account-dialog-title')).toBeVisible();
    await page.getByTestId('dialog-name').fill(name);
    await page.getByTestId('dialog-save').click();
    await expect(page.getByTestId('account-dialog-title')).toBeHidden();

    const row = page.getByTestId('account-row').filter({ hasText: name });
    await expect(row.first()).toBeVisible();
    // The snackbar confirms the create; wait it out so it does not
    // intercept the next click.
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    // State-changing operations confirm first: cancel leaves the
    // account open and sends nothing.
    const confirm = page.getByTestId('confirm-dialog');
    await row.first().getByTestId('account-close').click();
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText(name);
    await confirm.getByTestId('confirm-cancel').click();
    await expect(confirm).toBeHidden();
    await expect(row.first().getByTestId('account-close')).toBeVisible();

    // Accept: the reopen affordance replaces close.
    await row.first().getByTestId('account-close').click();
    await expect(confirm).toBeVisible();
    await confirm.getByTestId('confirm-accept').click();
    await expect(row.first().getByTestId('account-reopen')).toBeVisible();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    // Reopen confirms too, and restores the close affordance.
    await row.first().getByTestId('account-reopen').click();
    await expect(confirm).toBeVisible();
    await confirm.getByTestId('confirm-accept').click();
    await expect(row.first().getByTestId('account-close')).toBeVisible();
  });

  test('assigns an existing currency or creates one inline while setting up an account (issue #37)', async ({
    page,
  }) => {
    await page.goto('/accounts');
    // Idempotent ETL: the currency vocabulary exists even on a fresh
    // volume.
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();
    await expect(page.getByTestId('account-row').first()).toBeVisible();

    const ownedCurrencies = await (
      await page.request.get('/api/v1/owned/currencies', authHeaders())
    ).json();
    expect(ownedCurrencies.length).toBeGreaterThan(0);

    const stamp = Date.now();
    const name = `E2E Valuta Conta ${stamp}`;
    const currencyName = `Valuta E2E ${stamp}`;
    const currencyIso = `T${stamp % 100000}`;

    await page.getByTestId('accounts-new').click();
    await expect(page.getByTestId('account-dialog-title')).toBeVisible();
    await page.getByTestId('dialog-name').fill(name);

    // Assign path: the picker lists every owned currency plus the
    // «no currency» entry; choose the first one (name order).
    const first = ownedCurrencies[0] as { iso_code: string | null; name: string };
    const firstLabel = first.iso_code ?? first.name;
    await page.getByTestId('dialog-currency').click();
    const options = page.locator('mat-option');
    await expect(options).toHaveCount(ownedCurrencies.length + 1);
    await options.nth(1).click();
    await expect(page.getByTestId('dialog-currency')).toContainText(firstLabel);

    // Create path: the inline «+» form creates a currency and the
    // picker switches to it without reopening the dialog.
    await page.getByTestId('dialog-currency-new').click();
    await expect(page.getByTestId('dialog-currency-form')).toBeVisible();
    await page.getByTestId('dialog-currency-name').fill(currencyName);
    await page.getByTestId('dialog-currency-iso').fill(currencyIso);
    await page.getByTestId('dialog-currency-symbol').fill('¤');
    await page.getByTestId('dialog-currency-save').click();
    await expect(page.getByTestId('dialog-currency-form')).toBeHidden();
    await expect(page.getByTestId('dialog-currency')).toContainText(currencyIso);

    // A second creation with the same name is rejected with the
    // backend's actionable message (issue #37: duplicates). The form
    // keeps its contents for correction.
    await page.getByTestId('dialog-currency-new').click();
    await expect(page.getByTestId('dialog-currency-form')).toBeVisible();
    await page.getByTestId('dialog-currency-name').fill(currencyName);
    await page.getByTestId('dialog-currency-save').click();
    await expect(page.getByTestId('dialog-currency-error')).toContainText(currencyName);
    await page.getByTestId('dialog-currency-cancel').click();
    // The picker still carries the first (successful) creation.
    await expect(page.getByTestId('dialog-currency')).toContainText(currencyIso);

    await page.getByTestId('dialog-save').click();
    await expect(page.getByTestId('account-dialog-title')).toBeHidden();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    // The stored account carries the new currency (owned-id
    // vocabulary: `currency_owned_id` is the read-back identity).
    const currencies = await (
      await page.request.get('/api/v1/owned/currencies', authHeaders())
    ).json();
    const created = (currencies as { id: number; name: string }[])
      .filter((currency) => currency.name === currencyName)
      .at(-1)!;
    const accounts = await (
      await page.request.get('/api/v1/owned/accounts', authHeaders())
    ).json();
    const stored = (
      accounts as {
        name: string;
        currency_owned_id: number | null;
        currency_iso: string | null;
      }[]
    )
      .filter((account) => account.name === name)
      .at(-1)!;
    expect(stored.currency_iso).toBe(currencyIso);
    expect(stored.currency_owned_id).toBe(created.id);

    // Reopen the dialog for the account: the picker prefills with the
    // stored currency, and the choice survives a reload.
    const row = page.getByTestId('account-row').filter({ hasText: name }).last();
    await row.getByTestId('account-edit').click();
    await expect(page.getByTestId('account-dialog-title')).toBeVisible();
    await expect(page.getByTestId('dialog-currency')).toContainText(currencyIso);
    await page.getByTestId('dialog-cancel').click();
    await expect(page.getByTestId('account-dialog-title')).toBeHidden();

    await page.reload();
    await expect(row).toBeVisible();
    await expect(row).toContainText(name);

    // Minimum window size (issue body): the picker and the «+»
    // affordance stay visible and usable on a phone-width dialog.
    await page.setViewportSize({ width: 360, height: 740 });
    await row.getByTestId('account-edit').click();
    await expect(page.getByTestId('dialog-currency')).toBeVisible();
    await expect(page.getByTestId('dialog-currency-new')).toBeVisible();
    await page.getByTestId('dialog-cancel').click();
  });

  test('associates a pictogram and a colour with an account (Task 016 follow-up)', async ({
    page,
  }) => {
    await page.goto('/accounts');
    await expect(page.getByTestId('account-row').first()).toBeVisible();

    // The kind-group header pictogram sits on the 24 px token (user
    // decision 2026-12-26: «un po' più piccole, tipo 24»).
    await expect(
      page.locator('.kind-group__header .xm-icon[data-size="24"]').first(),
    ).toBeVisible();

    const name = 'E2E Icon Conta';
    await page.getByTestId('accounts-new').click();
    await expect(page.getByTestId('account-dialog-title')).toBeVisible();
    await page.getByTestId('dialog-name').fill(name);

    // Pick a bank logo: open the select, choose the option (the panel
    // renders lazily — the option lives in the overlay).
    await page.getByTestId('dialog-icon').click();
    const option = page
      .locator('mat-option')
      .filter({ hasText: 'FinecoBank' })
      .first();
    await expect(option).toBeVisible();
    await option.click();

    // Uncheck «colore suggerito» → the colour input and the live
    // preview appear; set a custom colour.
    await page.getByTestId('dialog-icon-color-suggested').locator('input').click();
    const colorInput = page.getByTestId('dialog-icon-color');
    await expect(colorInput).toBeVisible();
    await colorInput.fill('#123456');

    await page.getByTestId('dialog-save').click();
    await expect(page.getByTestId('account-dialog-title')).toBeHidden();

    // The row re-renders asynchronously (POST → reload): poll for it.
    // Earlier runs of this test left same-named rows behind (the e2e
    // volume is disposable), so take the newest one.
    const row = page.getByTestId('account-row').filter({ hasText: name }).last();
    await expect(row).toBeVisible();
    const icon = row.locator('.inst-chip');
    await expect(icon).toBeVisible();
    const background = await row
      .locator('.inst-mask')
      .evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(background).toBe('rgb(18, 52, 86)');

    // The white glyph chip (user decision 2026-12-26: «applica sfondo
    // bianco ai glifi»): the bank chip, the row pictogram chip and the
    // kind header chip all sit on the white token in the browser.
    await expect(icon).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(
      page.locator('.account-row xm-icon.xm-icon--chip').first(),
    ).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(
      page.locator('.kind-group__header xm-icon.xm-icon--chip').first(),
    ).toHaveCSS('background-color', 'rgb(255, 255, 255)');

    // The choice is persisted server-side (migration 0004).
    const accounts = await (await page.request.get('/api/v1/owned/accounts', authHeaders())).json();
    const stored = accounts.find(
      (account: { name: string; icon_id: string | null }) =>
        account.name === name && account.icon_id === 'fineco',
    );
    expect(stored).toBeTruthy();
    expect(stored.icon_color).toBe('#123456');
  });

  test('the hide-closed filter survives a page reload (persisted preference)', async ({
    page,
  }) => {
    await page.goto('/accounts');
    await expect(page.getByTestId('account-row').first()).toBeVisible();

    // The migrated database carries plenty of closed accounts, so the
    // filter visibly bites.
    const before = await page.getByTestId('account-row').count();
    const rows = page.getByTestId('account-row');
    const checkbox = page.locator('[data-testid="hide-closed"] input');
    await checkbox.check();
    await expect(checkbox).toBeChecked();
    // The filtered list re-renders asynchronously: poll until it bites.
    await expect.poll(() => rows.count()).toBeLessThan(before);
    const after = await rows.count();
    // The write-back effect flushes asynchronously: wait for the storage
    // write before reloading, or the reload can outrun it.
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('accounts.hideClosed')))
      .toBe('true');

    await page.reload();
    await expect(page.getByTestId('account-row').first()).toBeVisible();
    // The preference comes back checked and the filter is applied.
    await expect(checkbox).toBeChecked();
    expect(await page.getByTestId('account-row').count()).toBe(after);

    // Restore the default for the tests that follow.
    await checkbox.uncheck();
    await expect(checkbox).not.toBeChecked();
    await expect.poll(() => rows.count()).toBe(before);
  });
});

test.describe('Transactions (Task 007)', () => {
  test('loads the register with resolved names, amounts and statuses', async ({ page }) => {
    await page.goto('/');
    // Idempotent ETL: guarantees the owned register exists even on a
    // fresh volume.
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/transactions');
    await expect(page.getByTestId('transaction-row').first()).toBeVisible();
    // The pager reports the migrated volume (> 0 transactions) and the
    // status badge renders on the first row.
    await expect(page.getByTestId('transactions-pager')).toContainText(
      /[1-9]\d*\s(movimenti|transactions)/,
    );
    await expect(
      page.getByTestId('transaction-row').first().getByTestId('xm-badge').first(),
    ).toBeVisible();
  });

  test('filters the register by account and restores it with the clear button', async ({
    page,
  }) => {
    await page.goto('/transactions');
    await expect(page.getByTestId('transaction-row').first()).toBeVisible();

    // Pick the first real account in the dropdown (option 0 is «Tutti»).
    const accountSelect = page.getByTestId('filter-account');

    // The account filter leads the toolbar at (nearly) the full width;
    // the other filters follow it (phone feedback).
    const toolbarBox = (await page.getByTestId('transactions-toolbar').boundingBox())!;
    const accountBox = (await accountSelect.boundingBox())!;
    expect(accountBox.width).toBeGreaterThan(toolbarBox.width * 0.9);

    await accountSelect.click();
    const option = page.locator('mat-option').nth(1);
    const accountName = (await option.textContent())!.trim();
    await option.click();
    await expect(accountSelect).toContainText(accountName);
    // The filtered list re-renders asynchronously: poll until every row
    // (or none) belongs to the selected account.
    const rows = page.getByTestId('transaction-row');
    await expect
      .poll(
        async () => {
          const count = await rows.count();
          if (count === 0) return true;
          return (await rows.first().textContent())!.includes(accountName);
        },
        { timeout: 15_000 },
      )
      .toBe(true);

    // A memo search that matches nothing shows the no-results state.
    await page.getByTestId('filter-memo').fill('e2e-niente-match');
    await page.getByTestId('filter-memo').press('Enter');
    await expect(rows).toHaveCount(0);
    await expect(page.getByTestId('xm-empty-state')).toBeVisible();

    // Clear restores the unfiltered register (the select falls back to
    // «Tutti»/«All», so the account name is gone from its trigger).
    await page.getByTestId('filters-clear').click();
    await expect(rows.first()).toBeVisible();
    await expect(accountSelect).not.toContainText(accountName);
    // The memo search field stays visible like the other filters…
    await expect(page.getByTestId('filter-memo')).toBeVisible();
    // …and the toolbar's buttons sit on their own row, below it.
    const memoBox = (await page.getByTestId('filter-memo').boundingBox())!;
    const clearBox = (await page.getByTestId('filters-clear').boundingBox())!;
    expect(clearBox.y).toBeGreaterThan(memoBox.y);
  });

  test('changes the clearing status through the confirmation dialog', async ({ page }) => {
    await page.goto('/transactions');
    const row = page.getByTestId('transaction-row').first();
    await expect(row).toBeVisible();

    await row.getByTestId('tx-actions').click();
    // The row's current status is disabled; pick whichever of the two
    // remaining statuses is enabled (the ETL seeds everything uncleared,
    // but the owned volume is persistent).
    const reconciled = page.getByTestId('tx-status-reconciled');
    const cleared = page.getByTestId('tx-status-cleared');
    const target = (await reconciled.isEnabled()) ? reconciled : cleared;
    const targetText = ((await target.textContent()) ?? '').trim();
    await target.click();

    // D11: the state change confirms first.
    const confirm = page.getByTestId('confirm-dialog');
    await expect(confirm).toBeVisible();
    await confirm.getByTestId('confirm-accept').click();

    // The row reloads with the new status badge.
    await expect(row).toContainText(new RegExp(targetText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });
  });

  test('pages through the register with prev/next', async ({ page }) => {
    // The 50-per-page pager needs more rows than the fixture's seven.
    test.skip(!REAL_SOURCE, 'the fixture source has no second page');
    await page.goto('/transactions');
    await expect(page.getByTestId('transaction-row').first()).toBeVisible();

    const pager = page.getByTestId('transactions-pager');
    const next = page.getByTestId('page-next');
    await expect(next).toBeEnabled();
    await next.click();
    await expect(pager).toContainText(/Pagina 2|Page 2/);
    await expect(page.getByTestId('page-prev')).toBeEnabled();

    await page.getByTestId('page-prev').click();
    await expect(pager).toContainText(/Pagina 1|Page 1/);
    await expect(page.getByTestId('page-prev')).toBeDisabled();
  });

  test('opens the splits dialog and adds a split', async ({ page }) => {
    await page.goto('/transactions');
    const row = page.getByTestId('transaction-row').first();
    await expect(row).toBeVisible();

    await row.getByTestId('tx-actions').click();
    await page.getByTestId('tx-splits').click();
    const dialog = page.locator('app-splits-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('splits-context')).toBeVisible();

    await dialog.getByTestId('splits-add-amount').fill('12.5');
    await dialog.getByTestId('splits-add').click();
    // The snackbar confirms; the list re-renders with the new split.
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeVisible();
    await expect.poll(async () => dialog.getByTestId('split-row').count()).toBeGreaterThan(0);

    await dialog.getByTestId('splits-close').click();
    await expect(dialog).toBeHidden();
  });

  test('shows the memo as a sub-line under its row', async ({ page }) => {
    await page.goto('/transactions');
    await expect(page.getByTestId('transaction-row').first()).toBeVisible();

    // Most of the migrated ledger's first rows carry a memo: the
    // register renders it under the row, never in a squashed column
    // (rows without a memo have no sub-line — adjacency is pinned by
    // vitest).
    const memoRows = page.getByTestId('memo-row');
    await expect(memoRows.first()).toBeVisible();
    await expect(memoRows.first()).toContainText(/\S{4,}/);
    expect(await memoRows.count()).toBeGreaterThan(0);
    expect(await memoRows.count()).toBeLessThan(await page.getByTestId('transaction-row').count());

    // The sub-line starts under the second column: an empty gutter
    // occupies the first column's track, the memo spans the rest
    // (six data columns in the canonical order of a fresh context).
    const cells = memoRows.first().locator('td');
    await expect(cells).toHaveCount(2);
    await expect(cells.first()).toHaveText('');
    await expect(cells.nth(1)).toHaveAttribute('colspan', '6');
  });

  test('reorders the register columns by dragging a header', async ({ page }) => {
    await page.goto('/transactions');
    await expect(page.getByTestId('transaction-row').first()).toBeVisible();

    const headers = page.locator('thead th.draggable-col');
    const firstHeader = async () => ((await headers.first().textContent()) ?? '').trim();
    await expect.poll(firstHeader).toMatch(/Data|Date/);

    // Drag "Data" onto the last header: the column moves to the end.
    // CDK ignores a single-jump dragTo (it never crosses the drag
    // threshold) — drive the mouse in steps instead.
    const source = await headers.first().boundingBox();
    const target = await headers.last().boundingBox();
    expect(source).not.toBeNull();
    expect(target).not.toBeNull();
    if (source && target) {
      await page.mouse.move(
        source.x + source.width / 2,
        source.y + source.height / 2,
      );
      await page.mouse.down();
      await page.mouse.move(
        source.x + source.width / 2 + 8,
        source.y + source.height / 2,
        { steps: 3 },
      );
      await page.mouse.move(
        target.x + target.width / 2,
        target.y + target.height / 2,
        { steps: 12 },
      );
      await page.mouse.up();
    }
    await expect
      .poll(firstHeader)
      .toMatch(/Conto|Account|Categoria|Category|Contropartito|Counterparty|Importo|Amount|Stato|Status/);
    await expect(page.getByTestId('columns-reset')).toBeVisible();

    // Reset restores the canonical order.
    await page.getByTestId('columns-reset').click();
    await expect.poll(firstHeader).toMatch(/Data|Date/);
  });

  test('records and edits a manual transaction (issue #1)', async ({ page }) => {
    await page.goto('/transactions');
    await expect(page.getByTestId('transaction-row').first()).toBeVisible();

    // -- record: the header button opens the manual-entry dialog --
    await page.getByTestId('transactions-new').click();
    const dialog = page.locator('app-transaction-dialog');
    await expect(dialog.getByTestId('transaction-dialog-title')).toBeVisible();
    await expect(dialog.getByTestId('dialog-save')).toBeEnabled();

    // Account: open the picker and take the first option.
    await dialog.getByTestId('dialog-account').click();
    await page.locator('mat-option').first().click();

    await dialog.getByTestId('dialog-date').fill('2026-12-27');
    await dialog.getByTestId('dialog-amount').fill('-4,75');
    const memo = `e2e-manuale-${Date.now()}`;
    await dialog.getByTestId('dialog-memo').fill(memo);
    await dialog.getByTestId('dialog-save').click();
    await expect(dialog).toBeHidden();

    // The snackbar confirms; the register reloads.
    await expect(
      page
        .locator('mat-snack-bar-container')
        .filter({ hasText: /registrato|recorded/i })
        .first(),
    ).toBeVisible();

    // The owned volume accumulates every run: narrow the register to
    // this run's row through the memo filter (applied on Enter).
    await page.getByTestId('filter-memo').fill(memo);
    await page.getByTestId('filter-memo').press('Enter');
    const row = page.getByTestId('transaction-row').first();
    await expect(row).toBeVisible();
    await expect(row).toContainText(/4,75/);
    await expect(page.getByTestId('memo-row').first()).toContainText(memo);

    // -- edit: the row menu pre-fills the same dialog --
    await row.getByTestId('tx-actions').click();
    await page.getByTestId('tx-edit').click();
    await expect(dialog.getByTestId('transaction-dialog-title')).toContainText(
      /Modifica|Edit/,
    );
    await expect(dialog.getByTestId('dialog-amount')).toHaveValue('-4,75');
    await expect(dialog.getByTestId('dialog-memo')).toHaveValue(memo);
    await dialog.getByTestId('dialog-amount').fill('5,25');
    await dialog.getByTestId('dialog-save').click();
    await expect(dialog).toBeHidden();
    await expect(
      page
        .locator('mat-snack-bar-container')
        .filter({ hasText: /aggiornato|updated/i })
        .first(),
    ).toBeVisible();

    // The memo filter is still active and the row now shows the new amount.
    await expect(row).toContainText(/5,25/);
    await expect(page.getByTestId('memo-row').first()).toContainText(memo);

    // Wait the snackbars out: the container intercepts later tests' clicks.
    await expect(page.locator('mat-snack-bar-container').first()).toBeHidden({
      timeout: 8000,
    });
  });
});

test.describe('Categories & payees (Task 008)', () => {
  test('shows the category tree, expands it, filters by name and reads the SIC mappings', async ({
    page,
  }) => {
    // The migrated database is the source of the rows: run the ETL so a
    // fresh volume still carries the tree and the SIC mappings.
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/categories');
    const table = page.getByTestId('category-table');
    await expect(table).toBeVisible();
    // The migrated tree has two roots; their children stay hidden
    // while collapsed. (Real: SPESA/REDDITO with «Alimentazione» two
    // levels down; fixture: the tidy Alimentari/Stipendio roots with
    // the Supermercato child.)
    const rootExpense = REAL_SOURCE ? 'SPESA' : 'Alimentari';
    const rootIncome = REAL_SOURCE ? 'REDDITO' : 'Stipendio';
    const deepLeaf = REAL_SOURCE ? 'Alimentazione' : 'Supermercato';
    await expect(table).toContainText(rootExpense);
    await expect(table).toContainText(rootIncome);
    await expect(table).not.toContainText(deepLeaf);

    await page.getByTestId('expand-all').click();
    await expect(table).toContainText(deepLeaf);

    // Search switches the table to a flat, filtered list.
    const search = page.getByTestId('categories-search');
    await search.fill(REAL_SOURCE ? 'Alimentari' : 'Supermercato');
    await expect(table).toContainText(REAL_SOURCE ? 'alimentari e varie' : 'Supermercato');
    // A filter that matches nothing shows the empty state.
    await search.fill('zzz-nessun-risultato');
    await expect(
      page.getByTestId('xm-empty-state').filter({ hasText: /corrisponde|matches/ }).first(),
    ).toBeVisible();
    // Clearing the filter restores the tree (still expanded).
    await search.fill('');
    await expect(table).toContainText(deepLeaf);

    // The SIC section is read-only and carries the migrated mappings.
    const sic = page.getByTestId('sic-table');
    await expect(sic).toContainText(REAL_SOURCE ? '4011' : '5411');
    await expect(sic.locator('button')).toHaveCount(0);
  });

  test('creates a category and a payee through the dialogs', async ({ page }) => {
    await page.goto('/categories');
    await expect(page.getByTestId('category-table').getByTestId('category-row').first()).toBeVisible();

    const suffix = Date.now();
    const categoryName = `E2E Categoria ${suffix}`;
    await page.getByTestId('categories-new').click();
    await expect(page.getByTestId('category-dialog-title')).toBeVisible();
    await page.getByTestId('dialog-name').fill(categoryName);
    await page.getByTestId('dialog-save').click();
    await expect(page.getByTestId('category-dialog-title')).toBeHidden();
    const categoryRow = page
      .getByTestId('category-row')
      .filter({ hasText: categoryName })
      .last();
    await expect(categoryRow).toBeVisible();
    // The provenance badge is reserved for imports: the ETL rows
    // carry it, the new row (source_id null) carries none.
    await expect(page.getByTestId('category-table')).toContainText(
      /Importato da Money|Imported from Money/,
    );
    await expect(categoryRow).not.toContainText(/Importato da Money|Imported from Money/);
    // Wait the snackbar out so it does not intercept the next click.
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    const payeeName = `E2E Controparte ${suffix}`;
    await page.getByTestId('payee-new').click();
    await expect(page.getByTestId('payee-dialog-title')).toBeVisible();
    await page.getByTestId('dialog-name').fill(payeeName);
    await page.getByTestId('dialog-save').click();
    await expect(page.getByTestId('payee-dialog-title')).toBeHidden();
    const payeeRow = page
      .getByTestId('payee-row')
      .filter({ hasText: payeeName })
      .last();
    await expect(payeeRow).toBeVisible();
  });

  test('hides a payee, reveals it with the persisted toggle and deletes it', async ({
    page,
  }) => {
    await page.goto('/categories');
    await expect(page.getByTestId('payee-row').first()).toBeVisible();

    const name = `E2E Nascosta ${Date.now()}`;
    await page.getByTestId('payee-new').click();
    await page.getByTestId('dialog-name').fill(name);
    await page.locator('[data-testid="dialog-hidden"] input').check();
    await page.getByTestId('dialog-save').click();
    await expect(page.getByTestId('payee-dialog-title')).toBeHidden();
    // Hidden payees are filtered out while the toggle is off.
    await expect(
      page.getByTestId('payee-row').filter({ hasText: name }),
    ).toHaveCount(0);

    const showHidden = page.locator('[data-testid="show-hidden-payees"] input');
    await showHidden.check();
    const row = page.getByTestId('payee-row').filter({ hasText: name }).last();
    await expect(row).toBeVisible();
    await expect(row).toContainText(/Nascosta|Hidden/);
    // The preference write-back flushes asynchronously: wait for the
    // storage write before reloading, or the reload can outrun it.
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('categories.showHiddenPayees')))
      .toBe('true');

    await page.reload();
    await expect(row).toBeVisible();
    await expect(showHidden).toBeChecked();

    // Delete through the confirmation dialog.
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });
    await row.getByTestId('payee-delete').click();
    const confirm = page.getByTestId('confirm-dialog');
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText(name);
    await confirm.getByTestId('confirm-accept').click();
    await expect(row).toHaveCount(0);

    // Restore the default for the tests that follow.
    await showHidden.uncheck();
    await expect(showHidden).not.toBeChecked();
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('categories.showHiddenPayees')))
      .toBe('false');
  });

  test('refuses to delete a category still in use (409)', async ({ page }) => {
    await page.goto('/categories');
    const table = page.getByTestId('category-table');
    await expect(table).toContainText(REAL_SOURCE ? 'SPESA' : 'Alimentari');
    // 'Alimentari' (thousands of transactions in the real database, a
    // child in the fixture) is in use either way: expand the tree
    // first. The exact name filter keeps the other «alimentari…»
    // siblings out.
    await page.getByTestId('expand-all').click();
    const row = table
      .getByTestId('category-row')
      .filter({ has: page.locator('.name-cell__text', { hasText: /^Alimentari$/ }) })
      .first();
    await expect(row).toBeVisible();

    await row.getByTestId('category-delete').click();
    const confirm = page.getByTestId('confirm-dialog');
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText('Alimentari');
    await confirm.getByTestId('confirm-accept').click();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toContainText(/ancora in uso|in use/);
    // The row survives.
    await expect(row).toBeVisible();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });
  });
});

test.describe('Category activity & move (issue #29)', () => {
  /** The register's total, read from the pager's count span. */
  const registerCount = async (page: Page): Promise<number> => {
    const text = await page.locator('.pager__count').innerText();
    const match = text.match(/\d+/);
    return match === null ? -1 : Number(match[0]);
  };

  test('the count deep link opens the register: matching count, subtree opt-in and a preserved return', async ({
    page,
  }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/categories');
    const table = page.getByTestId('category-table');
    await expect(table).toBeVisible();
    // The tree starts collapsed and 'Alimentari' is NOT a root row
    // in either source's default view — expand everything FIRST so
    // the row renders; the persisted expansion is what the return
    // below pins.
    await page.getByTestId('expand-all').click();
    // 'Alimentari' exists in BOTH sources (real: thousands of
    // transactions; fixture: two) — the exact-name filter keeps the
    // «alimentari…» siblings out (the #28 pattern).
    const row = table
      .getByTestId('category-row')
      .filter({ has: page.locator('.name-cell__text', { hasText: /^Alimentari$/ }) })
      .first();
    await expect(row).toBeVisible();
    const countButton = row.getByTestId('category-activity');
    const displayed = Number((await countButton.innerText()).trim());
    expect(displayed).toBeGreaterThan(0);

    // The count IS the deep link.
    await countButton.click();
    await expect(page).toHaveURL(/\/transactions\?category=\d+/);

    // The register's default filter is direct-only: its count matches
    // the displayed one by construction (the acceptance's clause).
    await expect
      .poll(() => registerCount(page))
      .toBe(displayed);

    // The descendants opt-in shows only while a category is selected,
    // and grows the count (subtree ≥ direct; the real source's
    // Alimentari may carry no descendants, so ≥ is the honest pin).
    const subtree = page.locator('[data-testid="filter-subtree"] input');
    await expect(subtree).toBeVisible();
    await expect(subtree).not.toBeChecked();
    await subtree.check();
    await expect.poll(() => registerCount(page)).toBeGreaterThanOrEqual(displayed);

    // Return: the SPA history goes back to the (re-created) categories
    // page — the expansion survives (persisted), the target row's
    // count button receives focus and the persisted target clears.
    await page.goBack();
    const deepLeaf = REAL_SOURCE ? 'Alimentazione' : 'Supermercato';
    await expect(table).toContainText(deepLeaf);
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid')))
      .toBe('category-activity');
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('categories.activityTarget')))
      .toBe('null');
  });

  test('moves a category through the Sposta dialog — the subtree follows', async ({ page }) => {
    const suffix = Date.now();
    const parentName = `E2E Genitore ${suffix}`;
    const childName = `E2E Figlio ${suffix}`;

    await page.goto('/categories');
    const table = page.getByTestId('category-table');
    await expect(table).toBeVisible();

    // A parent with a child, both uniquely named (the volume keeps
    // every run's rows — the accumulate family).
    await page.getByTestId('categories-new').click();
    await page.getByTestId('dialog-name').fill(parentName);
    await page.getByTestId('dialog-save').click();
    await expect(page.getByTestId('category-dialog-title')).toBeHidden();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    await page.getByTestId('categories-new').click();
    await page.getByTestId('dialog-name').fill(childName);
    await page.getByTestId('dialog-parent').click();
    const parentOption = page
      .locator('mat-option')
      .filter({ hasText: parentName })
      .last();
    await parentOption.click();
    await page.getByTestId('dialog-save').click();
    await expect(page.getByTestId('category-dialog-title')).toBeHidden();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    // The move target: the other root (real: REDDITO, fixture:
    // Stipendio — both unique names in their source).
    const targetName = REAL_SOURCE ? 'REDDITO' : 'Stipendio';

    const parentRow = table
      .getByTestId('category-row')
      .filter({ has: page.locator('.name-cell__text', { hasText: parentName }) })
      .last();
    await parentRow.getByTestId('category-move').click();
    const moveDialog = page.getByTestId('category-move-dialog-title');
    await expect(moveDialog).toBeVisible();
    await expect(page.getByTestId('dialog-move-name')).toHaveText(parentName);
    await page.getByTestId('dialog-move-parent').click();
    // The picker indents every option ('  · name', the move dialog's
    // indentFor): anchor on the separator so 'IMMA-REDDITO' — a real
    // root whose name CONTAINS 'REDDITO' — cannot win the filter,
    // and take the LAST match (the move dialog's panel is the newest
    // in the DOM; a closed edit-dialog panel may linger).
    const targetOption = page
      .locator('mat-option')
      .filter({ hasText: new RegExp(`· ${targetName}\\s*$`) })
      .last();
    await targetOption.click();
    await page.getByTestId('dialog-move-save').click();
    await expect(moveDialog).toBeHidden();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toContainText(/Categoria spostata|Category moved/);
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    // The moved category left the root level: collapsed, its row is
    // gone from the visible list.
    await expect(
      table
        .getByTestId('category-row')
        .filter({ has: page.locator('.name-cell__text', { hasText: parentName }) }),
    ).toHaveCount(0);

    // The subtree follows by construction: expanding the target
    // reveals the moved parent, and expanding IT still reveals the
    // child underneath (references key on the id, never the path).
    const targetRow = table
      .getByTestId('category-row')
      .filter({ has: page.locator('.name-cell__text', { hasText: new RegExp(`^${targetName}$`) }) })
      .first();
    await targetRow.getByTestId('category-toggle').click();
    const movedRow = table
      .getByTestId('category-row')
      .filter({ has: page.locator('.name-cell__text', { hasText: parentName }) })
      .last();
    await expect(movedRow).toBeVisible();
    await movedRow.getByTestId('category-toggle').click();
    await expect(
      table
        .getByTestId('category-row')
        .filter({ has: page.locator('.name-cell__text', { hasText: childName }) })
        .last(),
    ).toBeVisible();
  });

  test('a zero-transaction category opens an empty register and duplicate leaf names stay separate', async ({
    page,
  }) => {
    const suffix = Date.now();
    const emptyName = `E2E Vuoto ${suffix}`;
    const dupName = `E2E Duplicato ${suffix}`;

    await page.goto('/categories');
    const table = page.getByTestId('category-table');
    await expect(table).toBeVisible();

    // A category with no transactions: its count is 0 and the deep
    // link opens the register's empty state (the acceptance's
    // «zero results»).
    await page.getByTestId('categories-new').click();
    await page.getByTestId('dialog-name').fill(emptyName);
    await page.getByTestId('dialog-save').click();
    await expect(page.getByTestId('category-dialog-title')).toBeHidden();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    const emptyRow = table
      .getByTestId('category-row')
      .filter({ has: page.locator('.name-cell__text', { hasText: emptyName }) })
      .last();
    await expect(emptyRow.getByTestId('category-activity')).toHaveText('0');
    await emptyRow.getByTestId('category-activity').click();
    await expect(page).toHaveURL(/\/transactions\?category=\d+/);
    await expect(
      page.getByTestId('xm-empty-state').filter({ hasText: /corrisponde|matches/ }).first(),
    ).toBeVisible();
    // The descendants opt-in is offered (a category IS selected).
    await expect(page.locator('[data-testid="filter-subtree"]')).toBeVisible();

    // Duplicate leaf names: the backend has no name guard (stable ids
    // disambiguate) — the dialog accepts the second one and both rows
    // render with their own deep link.
    await page.goto('/categories');
    await page.getByTestId('categories-new').click();
    await page.getByTestId('dialog-name').fill(dupName);
    await page.getByTestId('dialog-save').click();
    await expect(page.getByTestId('category-dialog-title')).toBeHidden();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });
    await page.getByTestId('categories-new').click();
    await page.getByTestId('dialog-name').fill(dupName);
    await page.getByTestId('dialog-save').click();
    await expect(page.getByTestId('category-dialog-title')).toBeHidden();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    const dupRows = table
      .getByTestId('category-row')
      .filter({ has: page.locator('.name-cell__text', { hasText: dupName }) });
    await expect(dupRows).toHaveCount(2);
    await expect(dupRows.first().getByTestId('category-activity')).toHaveCount(1);
    await expect(dupRows.last().getByTestId('category-activity')).toHaveCount(1);
  });
});

test.describe('Category groups (issue #28)', () => {
  test('creates a group, assigns it at creation, filters by it and deletes it', async ({
    page,
  }) => {
    await page.goto('/categories');
    await expect(page.getByTestId('group-section')).toBeVisible();
    const groupTable = page.getByTestId('group-table');
    await expect(groupTable).toBeVisible();

    const suffix = Date.now();
    const groupName = `E2E Gruppo ${suffix}`;

    // Create the group through its dialog (the volume keeps every
    // run's rows: the unique name + .last() keep this run's apart).
    await page.getByTestId('group-new').click();
    await expect(page.getByTestId('group-dialog-title')).toBeVisible();
    await page.getByTestId('dialog-name').fill(groupName);
    await page.getByTestId('dialog-save').click();
    await expect(page.getByTestId('group-dialog-title')).toBeHidden();
    const groupRow = groupTable
      .getByTestId('group-row')
      .filter({ hasText: groupName })
      .last();
    await expect(groupRow).toBeVisible();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    // A category created with the group picked in its dialog: the
    // Raggruppamento column shows the assignment.
    const categoryName = `E2E Categoria Gruppo ${suffix}`;
    await page.getByTestId('categories-new').click();
    await expect(page.getByTestId('category-dialog-title')).toBeVisible();
    await page.getByTestId('dialog-name').fill(categoryName);
    await page.getByTestId('dialog-group').click();
    await page.locator('mat-option', { hasText: groupName }).first().click();
    await page.getByTestId('dialog-save').click();
    await expect(page.getByTestId('category-dialog-title')).toBeHidden();
    const categoryRow = page
      .getByTestId('category-row')
      .filter({ hasText: categoryName })
      .last();
    await expect(categoryRow).toBeVisible();
    await expect(categoryRow.getByTestId('category-group')).toHaveText(groupName);
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    // An unassigned category renders the dash, never a guessed group.
    const otherName = `E2E Categoria Senza ${suffix}`;
    await page.getByTestId('categories-new').click();
    await page.getByTestId('dialog-name').fill(otherName);
    await page.getByTestId('dialog-save').click();
    await expect(page.getByTestId('category-dialog-title')).toBeHidden();
    const otherRow = page
      .getByTestId('category-row')
      .filter({ hasText: otherName })
      .last();
    await expect(otherRow.getByTestId('category-group')).toHaveText('—');
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    // The toolbar filter narrows the tree to the group's members.
    // The panel's open state is asserted both ways: an immediate
    // re-click of the trigger can toggle a mid-exit panel shut (the
    // exit animation of the first selection had not completed when
    // the restore step fired), so the exit is waited out first.
    const allOption = page
      .locator('mat-option')
      .filter({ hasText: /Tutti i raggruppamenti|All groups/ })
      .first();
    const groupOption = page
      .locator('mat-option')
      .filter({ hasText: groupName })
      .first();
    await page.getByTestId('group-filter').click();
    await expect(groupOption).toBeVisible();
    await groupOption.click();
    await expect(categoryRow).toBeVisible();
    await expect(otherRow).toHaveCount(0);
    // Restore «all groups» so the delete step sees the whole tree.
    await expect(allOption).toBeHidden();
    await page.getByTestId('group-filter').click();
    await expect(allOption).toBeVisible();
    await allOption.click();
    await expect(otherRow).toBeVisible();

    // Deleting the group unassigns its categories (the row survives).
    await groupRow.getByTestId('group-delete').click();
    const confirm = page.getByTestId('confirm-dialog');
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText(groupName);
    await confirm.getByTestId('confirm-accept').click();
    await expect(groupRow).toHaveCount(0);
    await expect(categoryRow.getByTestId('category-group')).toHaveText('—');
  });
});

test.describe('Classifications (issue #30)', () => {
  test('creates a dimension with an item tree, promotes on delete and cleans up', async ({
    page,
  }) => {
    await page.goto('/categories');
    const section = page.getByTestId('classification-section');
    await expect(section).toBeVisible();

    const suffix = Date.now();
    const dimName = `E2E Dim ${suffix}`;
    const rootName = `E2E Radice ${suffix}`;
    const childName = `E2E Figlio ${suffix}`;

    // The real source carries no dimension rows (its single CT row is
    // the degenerate hct = 0 «Categoria») — the create path is what
    // makes the vocabulary usable from a clean volume. The volume
    // keeps every run's rows: unique names + .last() keep this run's
    // apart (user-created dimensions have no slot, so they sort
    // first and by name — the newest timestamp lands last).
    await page.getByTestId('classification-new').click();
    await expect(page.getByTestId('classification-dialog-title')).toBeVisible();
    await page.getByTestId('dialog-name').fill(dimName);
    await page.getByTestId('dialog-save').click();
    await expect(page.getByTestId('classification-dialog-title')).toBeHidden();
    const panel = section
      .getByTestId('classification-panel')
      .filter({ hasText: dimName })
      .last();
    await expect(panel).toBeVisible();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    // Root item under the new dimension.
    await panel.getByTestId('classification-item-new').click();
    await expect(page.getByTestId('item-dialog-title')).toBeVisible();
    await page.getByTestId('dialog-name').fill(rootName);
    await page.getByTestId('dialog-classification').click();
    await page.locator('mat-option', { hasText: dimName }).last().click();
    await page.getByTestId('dialog-save').click();
    await expect(page.getByTestId('item-dialog-title')).toBeHidden();
    await expect(
      panel.getByTestId('classification-item-row').filter({ hasText: rootName }),
    ).toBeVisible();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    // Child item with a same-dimension parent (indented one level).
    await panel.getByTestId('classification-item-new').click();
    await page.getByTestId('dialog-name').fill(childName);
    await page.getByTestId('dialog-classification').click();
    await page.locator('mat-option', { hasText: dimName }).last().click();
    await page.getByTestId('dialog-parent').click();
    await page.locator('mat-option', { hasText: rootName }).first().click();
    await page.getByTestId('dialog-save').click();
    await expect(page.getByTestId('item-dialog-title')).toBeHidden();
    const childRow = panel
      .getByTestId('classification-item-row')
      .filter({ hasText: childName });
    await expect(childRow).toBeVisible();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    // Deleting the parent promotes the child: it survives, unassigned.
    const rootRow = panel
      .getByTestId('classification-item-row')
      .filter({ hasText: rootName });
    await rootRow.getByTestId('classification-item-delete').click();
    const confirm = page.getByTestId('confirm-dialog');
    await expect(confirm).toContainText(rootName);
    await confirm.getByTestId('confirm-accept').click();
    await expect(rootRow).toHaveCount(0);
    await expect(childRow).toBeVisible();

    // Empty the dimension, then delete it (409 while items exist).
    await childRow.getByTestId('classification-item-delete').click();
    const confirm2 = page.getByTestId('confirm-dialog');
    await expect(confirm2).toContainText(childName);
    await confirm2.getByTestId('confirm-accept').click();
    await expect(childRow).toHaveCount(0);
    await panel.getByTestId('classification-delete').click();
    const confirm3 = page.getByTestId('confirm-dialog');
    await expect(confirm3).toContainText(dimName);
    await confirm3.getByTestId('confirm-accept').click();
    await expect(panel).toHaveCount(0);
  });
});

/**
 * Selects a tax-filter option, waiting the panel's exit out before the
 * next trigger click (the #28 mid-exit trap: an immediate re-click can
 * toggle a mid-exit panel shut).
 */
async function pickTaxFilter(page: Page, label: RegExp): Promise<void> {
  await page.getByTestId('tax-filter').click();
  const option = page.locator('mat-option', { hasText: label }).first();
  await expect(option).toBeVisible();
  await option.click();
  await expect(option).toBeHidden();
}

test.describe('Tax category review (issue #31)', () => {
  test('marks and unmarks through the D11 confirm, never propagates to children and persists across reloads', async ({
    page,
  }) => {
    // The ETL carries the source's CAT.fTax flags: a fresh volume still
    // has imported marked categories (real: 56 marked, fixture: 1 —
    // shape-based assertions, never the exact count).
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/categories');
    const section = page.getByTestId('tax-section');
    await expect(section).toBeVisible();

    const suffix = Date.now();
    const parentName = `E2E Tasse ${suffix}`;
    const childName = `E2E Figlio Tasse ${suffix}`;

    // Locally created parent + child (the acceptance tests imported
    // AND locally created categories). Both start unmarked. The row
    // lookup scopes to the name cell: a child's breadcrumb carries
    // its parent's name, a bare row hasText would match both.
    const taxRow = (name: string) =>
      section
        .getByTestId('tax-row')
        .filter({ has: page.locator('.name-cell__text', { hasText: new RegExp(`^${name}$`) }) })
        .last();
    const taxBadge = (row: Locator) =>
      row.getByTestId('xm-badge').filter({ hasText: /Fiscale|Tax/ });

    await page.getByTestId('categories-new').click();
    await expect(page.getByTestId('category-dialog-title')).toBeVisible();
    await page.getByTestId('dialog-name').fill(parentName);
    await page.getByTestId('dialog-save').click();
    await expect(page.getByTestId('category-dialog-title')).toBeHidden();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    await page.getByTestId('categories-new').click();
    await page.getByTestId('dialog-name').fill(childName);
    await page.getByTestId('dialog-parent').click();
    await page.locator('mat-option', { hasText: parentName }).last().click();
    await page.getByTestId('dialog-save').click();
    await expect(page.getByTestId('category-dialog-title')).toBeHidden();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    const parentRow = taxRow(parentName);
    const childRow = taxRow(childName);
    await expect(parentRow).toBeVisible();
    await expect(childRow).toBeVisible();
    await expect(taxBadge(parentRow)).toHaveCount(0);

    // Mark the parent through the D11 confirmation.
    await parentRow.getByTestId('tax-toggle').click();
    const confirm = page.getByTestId('confirm-dialog');
    await expect(confirm).toContainText(parentName);
    await confirm.getByTestId('confirm-accept').click();
    await expect(taxBadge(parentRow)).toBeVisible();
    // The child never inherits the flag (the acceptance's «do not
    // silently propagate to child categories»).
    await expect(taxBadge(childRow)).toHaveCount(0);
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    // The marked filter keeps the flagged rows only; an imported
    // marked row exists in either source — toggle it off (it leaves
    // the filtered view) and back on.
    await pickTaxFilter(page, /Solo segnate|Marked only/);
    await expect(taxBadge(parentRow)).toBeVisible();
    const importedMarked = section
      .getByTestId('tax-row')
      .filter({ has: page.getByTestId('xm-badge').filter({ hasText: /Fiscale|Tax/ }) })
      .filter({ has: page.getByTestId('xm-badge').filter({ hasText: /Importato|Imported/ }) })
      .first();
    await expect(importedMarked).toBeVisible();
    const importedId = await importedMarked.getAttribute('data-id');
    await importedMarked.getByTestId('tax-toggle').click();
    const confirmOff = page.getByTestId('confirm-dialog');
    await expect(confirmOff).toContainText(/Rimuovere|Remove/);
    await confirmOff.getByTestId('confirm-accept').click();
    const importedRow = section.locator(`[data-testid="tax-row"][data-id="${importedId}"]`);
    await expect(importedRow).toHaveCount(0);

    // Restore the source state and check the unmarked filter: the
    // parent (now marked) drops out, the child stays.
    await pickTaxFilter(page, /Tutte le categorie|All categories/);
    await importedRow.getByTestId('tax-toggle').click();
    const confirmOn = page.getByTestId('confirm-dialog');
    await expect(confirmOn).toContainText(/Segnare|Mark the/);
    await confirmOn.getByTestId('confirm-accept').click();
    await expect(taxBadge(importedRow)).toBeVisible();
    await pickTaxFilter(page, /Solo non segnate|Unmarked only/);
    await expect(parentRow).toHaveCount(0);
    await expect(childRow).toBeVisible();
    await expect(taxBadge(childRow)).toHaveCount(0);

    // The change persists across a reload (the owned database is the
    // store) and is visible in BOTH views: the tree badge and the
    // tax row's badge. The filter is ephemeral: the reload resets it.
    await page.reload();
    await expect(section).toBeVisible();
    const treeRow = page
      .getByTestId('category-table')
      .getByTestId('category-row')
      .filter({ has: page.locator('.name-cell__text', { hasText: new RegExp(`^${parentName}$`) }) })
      .last();
    await expect(treeRow.getByTestId('xm-badge').filter({ hasText: /Fiscale|Tax/ })).toBeVisible();
    await expect(taxBadge(taxRow(parentName))).toBeVisible();

    // Unmark again: the locally created row goes back to unmarked and
    // the child is untouched (still unmarked, still parented).
    const markedParent = taxRow(parentName);
    await markedParent.getByTestId('tax-toggle').click();
    const confirm2 = page.getByTestId('confirm-dialog');
    await expect(confirm2).toContainText(parentName);
    await expect(confirm2).toContainText(/Rimuovere|Remove/);
    await confirm2.getByTestId('confirm-accept').click();
    await expect(taxBadge(markedParent)).toHaveCount(0);
    await expect(taxBadge(taxRow(childName))).toHaveCount(0);
  });
});

test.describe('Reports (Task 009, issue #18)', () => {
  test('shows the annual result, the account balances and the portfolio', async ({
    page,
  }) => {
    // The migrated database is the source of the rows: run the ETL so a
    // fresh volume still carries the ledger.
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    // The default selection is the annual result (issue #18's catalog).
    await page.goto('/reports');
    const annual = page.getByTestId('annual-table');
    await expect(annual).toBeVisible();
    // The real database spans several years (its 2028-dated giroconto
    // rows are not transfer pairs, so they count); newest year first.
    expect(await page.getByTestId('annual-row').count()).toBeGreaterThan(1);
    await expect(annual).toContainText('2026');
    await expect(page.getByTestId('annual-row').first()).toContainText(/20\d\d/);

    // The catalog menu switches the view: balances + the best-effort
    // investment portfolio live under their own entry.
    await page.locator('[data-entry="balances"]').click();
    await expect(page.getByTestId('position-table')).toBeVisible();
    await expect(page.getByTestId('balance-table')).toBeVisible();
    await expect
      .poll(() => page.getByTestId('balance-row').count())
      .toBeGreaterThan(0);
    await expect(page.getByTestId('portfolio-value')).toContainText(/\d/);
  });

  test('folds the ledger into the flow report and converts to a base currency', async ({
    page,
  }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    // The flow report lives under the category entry (the monthly
    // entry is the statement view — issue #24).
    await page.goto('/reports');
    await page.locator('[data-entry="spending-category"]').click();
    // The flow report folds the ledger server-side (no full-ledger
    // download): grouped rows + the totals row. Shape-based — the
    // e2e volume accumulates.
    const activity = page.getByTestId('activity-table');
    await expect(activity).toBeVisible();
    expect(await page.getByTestId('activity-row').count()).toBeGreaterThan(0);
    await expect(page.getByTestId('activity-total')).toBeVisible();

    // Regroup by category: the axis label follows the selection and
    // the rows reload (poll — the spinner branch replaces the table
    // while the request is in flight).
    await page.getByTestId('activity-groupby').click();
    const categoryOption = page.locator('mat-option', { hasText: 'Categoria' });
    await categoryOption.click();
    await expect(categoryOption).toBeHidden();
    await expect(activity).toContainText('Categoria');
    await expect
      .poll(() => page.getByTestId('activity-row').count())
      .toBeGreaterThan(0);

    // The shared base currency reloads the ACTIVE view; the position
    // table (another entry) grows the converted column.
    await page.getByTestId('base-currency').click();
    const eurOption = page.locator('mat-option').filter({ hasText: 'EUR' }).first();
    await eurOption.click();
    await expect(eurOption).toBeHidden();
    await expect(activity).toBeVisible();
    await page.locator('[data-entry="balances"]').click();
    await expect(page.getByTestId('position-table')).toBeVisible();
    expect(await page.getByTestId('position-row').count()).toBeGreaterThan(0);
    await expect(page.getByTestId('position-base').first()).toBeVisible();
  });

  test('saves, reopens and removes a favorite report across restarts', async ({
    page,
  }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/reports');
    // A unique name per run: the favorites volume accumulates.
    const name = `E2E fav ${Date.now()}`;
    await page.locator('[data-entry="spending-category"]').click();
    await expect(page.getByTestId('activity-table')).toBeVisible();

    // Save the current controls under a name.
    await page.getByTestId('fav-save-open').click();
    await page.getByTestId('fav-name').fill(name);
    await page.getByTestId('fav-save').click();
    const favorites = page.locator('[data-group="favorites"]');
    await expect(favorites).toContainText(name);

    // A case-insensitive duplicate is rejected inline (#37 pattern).
    await page.getByTestId('fav-save-open').click();
    await page.getByTestId('fav-name').fill(name.toUpperCase());
    await page.getByTestId('fav-save').click();
    await expect(page.getByTestId('fav-error')).toContainText(/già|already/i);
    await page.getByTestId('fav-cancel').click();

    // Reopen: the favorite re-selects its entry's controls and is
    // marked active.
    const favItem = favorites.locator('[data-entry]', { hasText: name });
    await favItem.click();
    await expect(favItem).toHaveClass(/catalog__item--active/);

    // The selection survives a reload (return to the same selection).
    await page.reload();
    await expect(
      page.locator('[data-group="favorites"] [data-entry]', { hasText: name }),
    ).toHaveClass(/catalog__item--active/);

    // Remove through D11 — and the emptied group disappears.
    await page.getByTestId('fav-remove').click();
    const confirm = page.getByTestId('confirm-dialog');
    await expect(confirm).toContainText(name);
    await confirm.getByTestId('confirm-accept').click();
    await expect(page.locator('[data-group="favorites"]')).toHaveCount(0);
    // The removed favorite was the active selection: the default
    // (annual) entry takes over.
    await expect(page.getByTestId('annual-table')).toBeVisible();
  });

  test('opens a specific report through its deep link', async ({ page }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    // The Home deep links (#13/#16) open a specific report directly.
    await page.goto('/reports?report=spending-category');
    await expect(page.getByTestId('view-title')).toContainText('Destinazioni di spesa');
    await expect(page.locator('[data-entry="spending-category"]')).toHaveClass(
      /catalog__item--active/,
    );
    await expect(page.getByTestId('activity-table')).toBeVisible();
    await expect
      .poll(() => page.getByTestId('activity-row').count())
      .toBeGreaterThan(0);
  });

  // -- The net worth (issue #20) ------------------------------------------------

  test('values the accounts and positions in the net-worth snapshot', async ({ page }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    // The catalog entry deep link: the snapshot view opens on it.
    await page.goto('/reports?report=net-worth');
    await expect(page.getByTestId('view-title')).toContainText('Patrimonio netto');
    await expect(page.locator('[data-entry="net-worth"]')).toHaveClass(
      /catalog__item--active/,
    );

    // One row per account (shape-based: the e2e volume accumulates and
    // the real source's securities quantities are zero).
    const table = page.getByTestId('networth-table');
    await expect(table).toBeVisible();
    await expect
      .poll(() => page.getByTestId('networth-row').count())
      .toBeGreaterThan(0);
    await expect(page.getByTestId('networth-total')).toContainText(/\d/);

    // The headline chart: three categorical bars (assets, liabilities,
    // net worth) over the same figures the total row carries.
    const chart = page.getByTestId('networth-chart');
    await expect(chart).toBeVisible();
    expect(await chart.locator('.xm-chart__fill').count()).toBe(3);

    // The as-of control replays the snapshot (the request fires on
    // change; poll the rows back).
    await page.getByTestId('networth-asof').fill('2026-06-30');
    await expect
      .poll(() => page.getByTestId('networth-row').count())
      .toBeGreaterThan(0);
    await expect(table).toBeVisible();

    // The balances link opens the position report (the contributing
    // account balances) — the selection moves like a menu pick.
    await page.getByTestId('networth-balances-link').click();
    await expect(page.getByTestId('position-controls')).toBeVisible();
    await expect(page.locator('[data-entry="balances"]')).toHaveClass(
      /catalog__item--active/,
    );
  });

  test('charts the month-end history and re-runs on the period', async ({ page }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/reports?report=net-worth-history');
    await expect(page.getByTestId('view-title')).toContainText('Andamento del patrimonio');
    await expect(page.locator('[data-entry="net-worth-history"]')).toHaveClass(
      /catalog__item--active/,
    );

    // One bar per month of the grid (the default window starts at the
    // ledger's coverage start — shape-based).
    const chart = page.getByTestId('nwhistory-chart');
    await expect(chart).toBeVisible();
    expect(await chart.locator('.xm-chart__fill').count()).toBeGreaterThan(0);
    await expect
      .poll(() => page.getByTestId('nwhistory-row').count())
      .toBeGreaterThan(0);

    // The period controls reload the ACTIVE view: a 2026 window is at
    // most twelve month-end points (the partial month caps at `to`).
    // The spinner branch REPLACES the table while the request is in
    // flight — the poll must wait for the re-rendered table (count > 0
    // AND <= 12), not merely for a count drop (0 during loading).
    await page.getByTestId('nwh-from').fill('2026-01-01');
    await page.getByTestId('nwh-to').fill('2026-12-31');
    await expect
      .poll(async () => {
        const n = await page.getByTestId('nwhistory-row').count();
        return n > 0 && n <= 12;
      })
      .toBe(true);
    await expect(page.getByTestId('nwhistory-table')).toContainText('2026-01');

    // The bar's deep link: the keyboard selection (End → Enter) opens
    // the snapshot at that month-end date.
    const lastAsOf = (
      await page.getByTestId('nwhistory-row').last().locator('td').nth(1).textContent()
    )?.trim();
    expect(lastAsOf).toBeTruthy();
    const plot = chart.locator('.xm-chart__plot');
    await plot.press('End');
    await plot.press('Enter');
    await expect(page.getByTestId('networth-controls')).toBeVisible();
    await expect(page.getByTestId('networth-asof')).toHaveValue(lastAsOf ?? '');
    await expect
      .poll(() => page.getByTestId('networth-row').count())
      .toBeGreaterThan(0);
  });

  // -- The account reports (issue #21) -----------------------------------------

  test('groups the account balances and replays them at an as-of date', async ({ page }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/reports?report=account-balances');
    await expect(page.getByTestId('view-title')).toContainText('Saldo conti');
    await expect(page.locator('[data-entry="account-balances"]')).toHaveClass(
      /catalog__item--active/,
    );

    // The groups and their subtotals: one subtotal per group, shape-
    // based (the e2e volume accumulates).
    const table = page.getByTestId('acctbal-table');
    await expect(table).toBeVisible();
    await expect.poll(() => page.getByTestId('acctbal-group').count()).toBeGreaterThan(0);
    const groups = await page.getByTestId('acctbal-group').count();
    expect(groups).toBeGreaterThan(0);
    await expect(page.getByTestId('acctbal-subtotal')).toHaveCount(groups);
    await expect(page.getByTestId('acctbal-total')).toContainText(/\d/);
    await expect.poll(() => page.getByTestId('acctbal-row').count()).toBeGreaterThan(0);

    // The as-of control replays the snapshot (poll — the spinner branch
    // replaces the table while the request is in flight).
    await page.getByTestId('acctbal-asof').fill('2026-06-30');
    await expect
      .poll(() => page.getByTestId('acctbal-group').count())
      .toBeGreaterThan(0);
    await expect(table).toBeVisible();
  });

  test('charts the account history and deep-links a period to the register', async ({
    page,
  }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/reports?report=account-history');
    await expect(page.getByTestId('view-title')).toContainText('Andamento storico del conto');
    await expect(page.locator('[data-entry="account-history"]')).toHaveClass(
      /catalog__item--active/,
    );

    // The multi-series chart + the dated table twin (every account by
    // default: the hint says so, shape-based counts).
    await expect(page.getByTestId('acchist-chart')).toBeVisible();
    await expect
      .poll(() => page.getByTestId('acchist-row').count())
      .toBeGreaterThan(0);
    await expect(page.getByTestId('acchist-all-hint')).toBeVisible();

    // Selecting one account re-runs the report for that series only.
    // The spinner branch REPLACES the table while the request is in
    // flight — the poll must wait for the re-rendered single-series
    // table (0 < count < rowsBefore), not merely for a count drop.
    const rowsBefore = await page.getByTestId('acchist-row').count();
    await page.getByTestId('acchist-account').first().locator('input').check();
    await expect(page.getByTestId('acchist-all-hint')).toBeHidden();
    await expect
      .poll(async () => {
        const n = await page.getByTestId('acchist-row').count();
        return n > 0 && n < rowsBefore;
      })
      .toBe(true);

    // The deep link opens the register over the point's own window.
    // Read the first row's period and as-of cells BEFORE the click and
    // assert the seeded filters — the window may legitimately hold no
    // rows (the grid starts at the ledger's coverage start, months
    // before the account's first transaction).
    const cells = await page
      .getByTestId('acchist-row')
      .first()
      .locator('td')
      .allInnerTexts();
    const period = (cells[1] ?? '').trim();
    const asOf = (cells[2] ?? '').trim();
    expect(period).toMatch(/^\d{4}-\d{2}$/);
    expect(asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await page.getByTestId('acchist-open').first().click();
    await expect(page).toHaveURL(/\/transactions\?account=\d+/);
    await expect(page).toHaveURL(new RegExp(`from=${period}-01`));
    await expect(page).toHaveURL(new RegExp(`to=${asOf}`));
    await expect(page.getByTestId('filter-from')).toHaveValue(`${period}-01`);
    await expect(page.getByTestId('filter-to')).toHaveValue(asOf);
  });

  test('sorts and filters the account details table', async ({ page }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/reports?report=account-details');
    await expect(page.getByTestId('view-title')).toContainText('Dettagli conto');
    await expect(page.locator('[data-entry="account-details"]')).toHaveClass(
      /catalog__item--active/,
    );

    const table = page.getByTestId('accdetails-table');
    await expect(table).toBeVisible();
    await expect
      .poll(() => page.getByTestId('accdetails-row').count())
      .toBeGreaterThan(0);

    // Sorting: the name header is active ascending by default; a click
    // flips it to descending (aria-sort is the contract).
    const nameHeader = table.locator('th').first();
    await expect(nameHeader).toHaveAttribute('aria-sort', 'ascending');
    await page.getByTestId('accd-sort').first().click();
    await expect(nameHeader).toHaveAttribute('aria-sort', 'descending');
    await page.getByTestId('accd-sort').first().click();
    await expect(nameHeader).toHaveAttribute('aria-sort', 'ascending');

    // The closed filter narrows the table (every visible row is closed
    // when any remains — the e2e volume may hold none).
    const before = await page.getByTestId('accdetails-row').count();
    await page.getByTestId('accd-closed').locator('input').check();
    await expect
      .poll(() => page.getByTestId('accdetails-row').count())
      .toBeLessThanOrEqual(before);
    const after = await page.getByTestId('accdetails-row').count();
    if (after > 0) {
      await expect(page.getByTestId('accdetails-row').first()).toContainText(/Chiuso|closed/i);
    }
  });

  // -- The monthly statement (issue #24) ---------------------------------------

  test('renders the statement archive and navigates months without losing the scope', async ({
    page,
  }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/reports?report=monthly');
    await expect(page.getByTestId('view-title')).toContainText('Rendiconto mensile');
    await expect(page.locator('[data-entry="monthly"]')).toHaveClass(/catalog__item--active/);

    // The archive: one row per covered month, reverse chronological
    // (shape-based — the e2e volume accumulates and the real source
    // spans 2007→2028 while the fixture starts at 2001).
    const archive = page.getByTestId('statement-archive');
    await expect(archive).toBeVisible();
    await expect
      .poll(() => page.getByTestId('statement-month').count())
      .toBeGreaterThan(0);

    // The current month opens selected and flagged in progress; its
    // window is partial and the note carries it.
    const currentRow = page
      .getByTestId('statement-month')
      .filter({ hasText: /In corso|In progress/ });
    await expect(currentRow).toHaveCount(1);
    await expect(currentRow).toHaveClass(/statement-row--selected/);
    await expect(page.getByTestId('statement-partial')).toContainText(/parziale|partial/i);

    // The comparison section (T08): the three metrics.
    const comparison = page.getByTestId('statement-comparison');
    await expect(comparison).toBeVisible();
    await expect(comparison.getByTestId('comparison-row')).toHaveCount(3);
    await expect(comparison).toContainText(/Reddito totale|Total income/);
    await expect(comparison).toContainText(/Risparmi potenziali|Potential savings/);

    // The account scope: the statement's own select re-runs the fold
    // and the shared chip carries the scope.
    await page.getByTestId('statement-account').click();
    const option = page.locator('mat-option').nth(1);
    const accountName = ((await option.textContent()) ?? '').trim();
    expect(accountName.length).toBeGreaterThan(0);
    await option.click();
    await expect(option).toBeHidden();
    const chip = page.locator('[data-testid="filter-chips"] [data-chip="account"]');
    await expect(chip).toContainText(accountName);

    // Previous/next navigation is client-side (no request) and the
    // scope survives by construction (the acceptance's clause).
    const selectedPeriod = () =>
      page.locator('.statement-row--selected').getAttribute('data-period');
    const periodBefore = await selectedPeriod();
    expect(periodBefore).toMatch(/^\d{4}-\d{2}$/);
    await page.getByTestId('statement-prev').click();
    await expect
      .poll(async () => (await selectedPeriod()) !== periodBefore)
      .toBe(true);
    await expect(chip).toContainText(accountName);
    await page.getByTestId('statement-next').click();
    await expect
      .poll(async () => (await selectedPeriod()) === periodBefore)
      .toBe(true);

    // The register deep link carries the month's own window (T09's
    // consumer is #26's detail panel; the register is provisional).
    await page.getByTestId('statement-open').click();
    await expect(page).toHaveURL(/\/transactions\?from=\d{4}-\d{2}-\d{2}/);
    await expect(page).toHaveURL(/to=\d{4}-\d{2}-\d{2}/);
    await expect(page).toHaveURL(/account=\d+/);
    await expect(page.getByTestId('filter-from')).toHaveValue(`${periodBefore}-01`);
  });

  // -- The spending breakdown (issue #25) -------------------------------------

  test('compares monthly spending with stable pies, observations and a detail dialog', async ({
    page,
  }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/reports?report=monthly');
    await expect(page.getByTestId('view-title')).toContainText('Rendiconto mensile');
    await expect
      .poll(() => page.getByTestId('statement-month').count())
      .toBeGreaterThan(1);

    // The archive's OLDEST month: no previous fold — the pie grid
    // shows a single figure and the observations carry the honest
    // no-history note (shape-based: the volume accumulates).
    await page.getByTestId('statement-month').last().click();
    await expect(page.getByTestId('statement-breakdown')).toBeVisible();
    await expect(page.getByTestId('pie-fig-curr')).toBeVisible();
    await expect(page.getByTestId('pie-fig-prev')).toHaveCount(0);
    // #26: the month-total button rides INSIDE the pie figure — the
    // oldest month has no previous fold, so no previous total.
    await expect(page.getByTestId('pie-total-prev')).toHaveCount(0);
    await expect(page.getByTestId('statement-observations')).toContainText(
      /Storia non disponibile|No history/i,
    );

    // The second month: BOTH pies (the previous fold joins the
    // forkJoin) and the selected pie renders its slices — or the
    // honest empty state (never a broken chart).
    await page.getByTestId('statement-next').click();
    await expect(page.getByTestId('pie-fig-prev')).toBeVisible();
    await expect(page.getByTestId('pie-fig-curr')).toBeVisible();
    await expect
      .poll(() =>
        page
          .getByTestId('pie-fig-curr')
          .locator('[data-testid="pie-svg"], [data-testid="chart-empty"]')
          .count(),
      )
      .toBe(1);

    // The accessible twin: the comparison table renders rows.
    const table = page.getByTestId('category-comparison');
    await expect(table).toBeVisible();
    await expect
      .poll(() => table.getByTestId('category-comparison-row').count())
      .toBeGreaterThan(0);

    // A comparison row opens the detail dialog for the exact month
    // and category; closing restores the report.
    await table.getByTestId('category-comparison-row').first().click();
    const dialogTitle = page.getByTestId('statement-detail-title');
    await expect(dialogTitle).toBeVisible();
    await expect(page.getByTestId('sd-window')).toContainText(/\d{4}-\d{2}-\d{2}/);
    await expect
      .poll(() =>
        page.locator('[data-testid="sd-table"], [data-testid="sd-empty"]').count(),
      )
      .toBe(1);
    await page.getByTestId('statement-detail-close').click();
    await expect
      .poll(async () => (await dialogTitle.count()))
      .toBe(0);
    await expect(page.getByTestId('statement-breakdown')).toBeVisible();

    // #26 — the month total opens the detail dialog over the WHOLE
    // category set (kept slices + Altre members), titled with the
    // month's own scope; the columns sort and the close restores.
    await page.getByTestId('pie-total-curr').click();
    const totalTitle = page.getByTestId('statement-detail-title');
    await expect(totalTitle).toContainText(/Totale spese|Expense total/);
    await expect(page.getByTestId('sd-window')).toContainText(
      /\d{4}-\d{2}-\d{2}/,
    );
    await expect
      .poll(() =>
        page.locator('[data-testid="sd-table"], [data-testid="sd-empty"]').count(),
      )
      .toBe(1);

    // The default sort is date-descending: the header flips to
    // ascending and back (the pure detailSortToggle contract).
    const dateHeader = page.getByTestId('sd-th-date');
    await expect(dateHeader).toHaveAttribute('aria-sort', 'descending');
    await page.getByTestId('sd-sort-date').click();
    await expect(dateHeader).toHaveAttribute('aria-sort', 'ascending');
    await page.getByTestId('sd-sort-date').click();
    await expect(dateHeader).toHaveAttribute('aria-sort', 'descending');

    await page.getByTestId('statement-detail-close').click();
    await expect
      .poll(async () => (await totalTitle.count()))
      .toBe(0);
    await expect(page.getByTestId('statement-breakdown')).toBeVisible();

    // Narrow viewport: the two pies STACK (the acceptance's clause —
    // the grid collapses below 720 px). The pie charts re-render on
    // the resize (the svg is sized responsively), so the geometry is
    // polled, not read once (the ADR-017 polling family — a one-shot
    // boundingBox mid-re-layout measured the figures on the same row).
    await page.setViewportSize({ width: 360, height: 740 });
    await expect
      .poll(
        async () => {
          const prevBox = await page.getByTestId('pie-fig-prev').boundingBox();
          const currBox = await page.getByTestId('pie-fig-curr').boundingBox();
          if (prevBox === null || currBox === null) return false;
          return currBox.y > prevBox.y + prevBox.height / 2;
        },
        { message: 'the two statement pies stack below 720 px' },
      )
      .toBe(true);

    // Navigation re-runs the breakdown pair: back on the oldest
    // month the previous pie disappears again (the scope is the
    // statement's own — no account filter is set here).
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.getByTestId('statement-prev').click();
    await expect
      .poll(async () => (await page.getByTestId('pie-fig-prev').count()))
      .toBe(0);
    await expect(page.getByTestId('pie-fig-curr')).toBeVisible();
  });

  // -- The «Spese personali» catalogue (issue #22) ---------------------------

  test('lists the nine «Spese personali» entries', async ({ page }) => {
    // The catalogue is static: no ETL needed, the nine entries and
    // their titles are always listed under the spending group
    // (issue #23 grew it from five).
    await page.goto('/reports');
    const spending = page.locator('[data-group="spending"]');
    await expect(spending.locator('[data-entry]')).toHaveCount(9);
    const titles: ReadonlyArray<readonly [string, RegExp]> = [
      ['spending-category', /Destinazioni di spesa/],
      ['spending-payee', /Suddivisione spese/],
      ['spend-by-category', /Spese suddivise per categoria/],
      ['spend-by-payee', /Spese suddivise per beneficiario/],
      ['account-operations', /Operazioni conto/],
      ['cash-flow', /Flusso di cassa mensile/],
      ['income-expense', /Incassi e spese/],
      ['budget-personal', /Budget personale/],
      ['budget-variance', /Scostamenti dal budget/],
    ];
    for (const [id, title] of titles) {
      await expect(spending.locator(`[data-entry="${id}"]`)).toContainText(title);
    }
  });

  test('folds the ledger into the monthly cash flow and projects an account', async ({
    page,
  }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    // The catalogue link opens the intended view.
    await page.goto('/reports');
    await page.locator('[data-entry="cash-flow"]').click();
    await expect(page.getByTestId('view-title')).toContainText('Flusso di cassa mensile');

    // The monthly grid renders one row per window month (the entry
    // opens on the rolling 12-month preset: gap months carry the
    // «Nessun movimento» badge, clipped edges the «In corso» one —
    // shape-based, the volume accumulates).
    const table = page.getByTestId('cashflow-table');
    await expect(table).toBeVisible();
    await expect
      .poll(() => page.getByTestId('cashflow-row').count())
      .toBeGreaterThan(0);

    // With no account filter the projection stays a hint; picking
    // one loads the schedule projection (opening/closing legs).
    await expect(page.getByTestId('cashflow-projection-hint')).toBeVisible();
    await page.getByTestId('cf-account').click();
    const account = page.locator('mat-option').nth(1);
    await account.click();
    await expect(account).toBeHidden();
    const projection = page.getByTestId('cashflow-projection');
    await expect(projection).toBeVisible();
    await expect(page.getByTestId('cashflow-opening')).toContainText(/\d/);
    await expect(page.getByTestId('cashflow-closing')).toContainText(/\d/);
  });

  test('compares income and expenses and links to the annual report', async ({ page }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/reports?report=income-expense');
    await expect(page.getByTestId('view-title')).toContainText('Incassi e spese');

    // The totals table + the surplus/deficit badge (shape-based).
    const totals = page.getByTestId('incomeexpense-totals');
    await expect(totals).toBeVisible();
    await expect(totals).toContainText(/\d/);
    await expect(page.getByTestId('incomeexpense-state')).toBeVisible();

    // The register deep link carries the fold's resolved window.
    await page.getByTestId('incomeexpense-open').click();
    await expect(page).toHaveURL(/\/transactions\?/);

    // The annual link switches the view to the annual report.
    await page.goto('/reports?report=income-expense');
    await expect(page.getByTestId('incomeexpense-totals')).toBeVisible();
    await page.getByTestId('incomeexpense-annual').click();
    await expect(page.getByTestId('annual-table')).toBeVisible();
  });

  test('presents the personal budget summary and links to the budget page', async ({ page }) => {
    // The ETL seeds the source budget (nameless); the reports view
    // reuses the budget page's variance service shape.
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/reports?report=budget-personal');
    await expect(page.getByTestId('view-title')).toContainText('Budget personale');
    await expect(page.getByTestId('budget-name')).toBeVisible();

    if (REAL_SOURCE) {
      // The real seeded budget has no period: the plan-only note
      // replaces the period chip and the figures stay away (the
      // shared table's period note says so too).
      await expect(page.getByTestId('budget-plan-only')).toBeVisible();
      await expect(page.getByTestId('budget-period')).toBeHidden();
      await expect(page.getByTestId('budget-figures')).toBeHidden();
    } else {
      await expect(page.getByTestId('budget-period')).toBeVisible();
    }

    const table = page.getByTestId('budget-table');
    await expect(table).toBeVisible();
    await expect(table.getByTestId('budget-item-row').first()).toBeVisible();
    await expect(page.getByTestId('budget-total-row')).toBeVisible();
    await expect(page.getByTestId('budget-convention')).toBeVisible();

    // The manage link lands on the budget page.
    await page.getByTestId('budget-manage').click();
    await expect(page).toHaveURL(/\/budget$/);
  });

  test('lists the budget variances with the shared plan-vs-actual table', async ({ page }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/reports?report=budget-variance');
    await expect(page.getByTestId('view-title')).toContainText('Scostamenti dal budget');
    await expect(page.getByTestId('budgetvariance-select')).toBeVisible();

    const table = page.getByTestId('budgetvariance-table');
    await expect(table).toBeVisible();
    await expect(table.getByTestId('budget-item-row').first()).toBeVisible();
    await expect(page.getByTestId('budget-total-row')).toBeVisible();
    await expect(page.getByTestId('budgetvariance-convention')).toBeVisible();

    // The shared table's period note follows the budget's period
    // (the real seeded budget has none → the no-period fallback).
    if (REAL_SOURCE) {
      await expect(page.getByTestId('budget-period-note')).toContainText(/periodo/i);
    }
  });

  test('folds the ledger into the grouped spending lists', async ({ page }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/reports?report=spend-by-category');
    await expect(page.getByTestId('view-title')).toContainText(
      'Spese suddivise per categoria',
    );
    // Groups + rows, shape-based (the e2e volume accumulates; both
    // the real source and the fixture carry ledger rows).
    await expect
      .poll(() => page.getByTestId('spend-group').count())
      .toBeGreaterThan(0);
    await expect
      .poll(() => page.getByTestId('spend-row').count())
      .toBeGreaterThan(0);
    await expect(page.getByTestId('spend-total')).toContainText(/\d/);

    // The direction filter is client-side: «Uscente» keeps the
    // expense rows and the table re-renders in place.
    await page.getByTestId('spend-direction').click();
    const outOption = page.locator('mat-option').filter({ hasText: /Uscente|Out/ });
    await outOption.click();
    await expect(outOption).toBeHidden();
    await expect
      .poll(() => page.getByTestId('spend-row').count())
      .toBeGreaterThan(0);

    // The account-operations entry folds the SAME ledger flat: rows
    // with no group headings (transfers ride the row badges).
    await page.locator('[data-entry="account-operations"]').click();
    await expect(page.getByTestId('view-title')).toContainText('Operazioni conto');
    await expect(page.getByTestId('spend-table')).toBeVisible();
    await expect
      .poll(() => page.getByTestId('spend-row').count())
      .toBeGreaterThan(0);
    await expect(page.getByTestId('spend-group')).toHaveCount(0);

    // Each overview opens its exact contributing detail (T09): the
    // destinations row opens the windowed detail dialog; the entry's
    // preset window is empty (custom), so the dialog's own window
    // line is not asserted here.
    await page.locator('[data-entry="spending-category"]').click();
    await expect
      .poll(() => page.getByTestId('activity-row').count())
      .toBeGreaterThan(0);
    await page.getByTestId('activity-detail').first().click();
    const dialogTitle = page.getByTestId('statement-detail-title');
    await expect(dialogTitle).toBeVisible();
    await expect
      .poll(() =>
        page.locator('[data-testid="sd-table"], [data-testid="sd-empty"]').count(),
      )
      .toBe(1);
    await page.getByTestId('statement-detail-close').click();
    await expect
      .poll(async () => (await dialogTitle.count()))
      .toBe(0);
  });

  test('the dashboard financial card summarises the latest year and links to the reports', async ({
    page,
  }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/');
    await expect(page.getByTestId('financial-card')).toBeVisible();
    await expect(page.getByTestId('financial-year')).toContainText(/20\d\d/);
    await expect(page.getByTestId('financial-income')).toContainText(/\d/);
    await expect(page.getByTestId('financial-portfolio')).toContainText(/\d/);
    await page.getByTestId('financial-open').click();
    await expect(page).toHaveURL(/\/reports$/);
    await expect(page.getByTestId('reports-page')).toBeVisible();
  });
});
test.describe('Schedule', () => {
  test('backfills the rules from the source families and renders the grid', async ({ page }) => {
    // The migrated database is the source: run the ETL so a fresh
    // volume still carries the recurrence families (TRN.frq 3/4/5).
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/schedule');
    const rules = page.getByTestId('schedule-rules-table');
    await expect(rules).toBeVisible();
    await expect(
      rules.getByTestId('schedule-rule-row').first(),
    ).toBeVisible();
    // Every rule carries a frequency badge (the three source values).
    await expect(rules).toContainText(/Mensile|Trimestrale|Annuale|Monthly|Quarterly|Yearly/);

    // The occurrence grid materialises lazily: rows or the empty
    // state — both are valid answers of the same query.
    const occurrences = page.getByTestId('schedule-occurrences-table');
    const empty = page.getByTestId('schedule-occurrences-empty');
    await expect(occurrences.or(empty).first()).toBeVisible();

    // Pause a rule: the badge appears and its occurrences leave the
    // schedule; resume brings them back.
    const first = rules.getByTestId('schedule-rule-row').first();
    const ruleId = await first.getAttribute('data-id');
    await first.getByTestId('schedule-pause').click();
    const ruleRow = () => rules.locator(`tr[data-id="${ruleId}"]`);
    await expect
      .poll(async () => ruleRow().getAttribute('data-paused'))
      .toBe('true');
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });
    await ruleRow().getByTestId('schedule-resume').click();
    await expect
      .poll(async () => ruleRow().getAttribute('data-paused'))
      .toBe('false');
  });

  test('records and skips an occurrence', async ({ page }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/schedule');
    const occurrences = page.getByTestId('schedule-occurrences-table');
    await expect(occurrences).toBeVisible();

    // Record the first pending occurrence: a transaction is created
    // and the row turns `recorded` (hidden until the toggle is on).
    // The volume accumulates every run's rows, so `.first()` alone
    // may be an earlier run's recorded/skipped row — filter for the
    // record button instead.
    const firstRow = occurrences
      .getByTestId('schedule-occurrence-row')
      .filter({ has: page.getByTestId('schedule-record') })
      .first();
    const occId = await firstRow.getAttribute('data-id');
    await firstRow.getByTestId('schedule-record').click();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeVisible();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });
    await page.getByTestId('schedule-show-recorded').locator('input').check();
    const occRow = () => occurrences.locator(`tr[data-id="${occId}"]`);
    await expect
      .poll(async () => occRow().getAttribute('data-status'))
      .toBe('recorded');

    // Skip another pending occurrence: it stays visible, marked.
    const pending = occurrences
      .getByTestId('schedule-occurrence-row')
      .filter({ has: page.getByTestId('schedule-record') })
      .first();
    const pendingId = await pending.getAttribute('data-id');
    await pending.getByTestId('schedule-skip').click();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });
    const pendingRow = () => occurrences.locator(`tr[data-id="${pendingId}"]`);
    await expect
      .poll(async () => pendingRow().getAttribute('data-status'))
      .toBe('skipped');
  });

  test('one-off occurrence: review before posting, record exactly once (issue #34)', async ({
    page,
  }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    // The one-off rule goes through the API (the dialog's once flow
    // is pinned in vitest); the memo stamp keeps the accumulated
    // volume's runs apart.
    const accounts = await (
      await page.request.get('/api/v1/owned/accounts', authHeaders())
    ).json();
    const memo = `E2E una tantum ${Date.now()}`;
    const created = await page.request.post('/api/v1/owned/recurrences', {
      ...authHeaders(),
      data: {
        account_id: accounts[0].id,
        category_id: null,
        payee_id: null,
        amount: 12.34,
        vat: null,
        memo,
        frequency: 'once',
        start_date: '2027-06-15',
        end_date: null,
      },
    });
    expect(created.ok()).toBeTruthy();
    const rule = await created.json();
    expect(rule.frequency).toBe('once');

    // Its single occurrence: the start date IS the due date, and the
    // amount rides as an estimate until a review confirms it.
    const occurrences = await (
      await page.request.get('/api/v1/owned/occurrences', authHeaders())
    ).json();
    const occ = occurrences.find(
      (o: { recurrence_id: number; due_date: string; estimated: boolean }) =>
        o.recurrence_id === rule.id,
    );
    expect(occ).toBeTruthy();
    expect(occ.due_date).toBe('2027-06-15');
    expect(occ.estimated).toBe(true);

    // Review it in the agenda: the horizon deep link lifts the bound
    // (the due date sits months out).
    await page.goto('/schedule?horizon=all');
    const table = page.getByTestId('schedule-occurrences-table');
    const row = table.locator(`tr[data-id="${occ.id}"]`);
    await expect(row).toBeVisible();
    await row.getByTestId('schedule-review').click();
    const dialog = page.locator('app-occurrence-review-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('review-estimated-hint')).toBeVisible();
    await expect(dialog.getByTestId('review-amount')).toHaveValue('12.34');

    // Adjust the amount and confirm: the estimate marker clears.
    await dialog.getByTestId('review-amount').fill('20.5');
    await dialog.getByTestId('review-save').click();
    await expect(
      page
        .locator('.mdc-snackbar, mat-snack-bar-container')
        .filter({ hasText: /revisionata|reviewed/i })
        .first(),
    ).toBeVisible();
    await expect
      .poll(async () => {
        const list = await (
          await page.request.get('/api/v1/owned/occurrences', authHeaders())
        ).json();
        return list.find((o: { id: number }) => o.id === occ.id)?.estimated;
      })
      .toBe(false);

    // A memo-only rule edit keeps the reviewed occurrence (the
    // two-tier drop policy: only untouched estimates re-sync).
    const patched = await page.request.patch(`/api/v1/owned/recurrences/${rule.id}`, {
      ...authHeaders(),
      data: {
        account_id: accounts[0].id,
        category_id: null,
        payee_id: null,
        amount: 12.34,
        vat: null,
        memo: `${memo} (editata)`,
        frequency: 'once',
        start_date: '2027-06-15',
        end_date: null,
      },
    });
    expect(patched.ok()).toBeTruthy();
    await expect
      .poll(async () => {
        const list = await (
          await page.request.get('/api/v1/owned/occurrences', authHeaders())
        ).json();
        const mine = list.find((o: { id: number }) => o.id === occ.id);
        return mine ? `${mine.amount}/${mine.due_date}` : 'gone';
      })
      .toBe('20.5/2027-06-15');

    // Record: exactly one transaction, even on retry — the UI click
    // and two API replays all answer the same transaction.
    await row.getByTestId('schedule-record').click();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });
    const first = await (
      await page.request.post(`/api/v1/owned/occurrences/${occ.id}/record`, authHeaders())
    ).json();
    const second = await (
      await page.request.post(`/api/v1/owned/occurrences/${occ.id}/record`, authHeaders())
    ).json();
    expect(first.id).toBe(second.id);
    expect(first.amount).toBe(20.5);
    expect(first.memo).toContain('E2E una tantum');
  });

  test('the register deep-links a new rule, prefilled from the row', async ({ page }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/transactions');
    const row = page.getByTestId('transaction-row').first();
    await expect(row).toBeVisible();
    await row.getByTestId('tx-actions').click();
    await page.getByTestId('tx-recurring').click();

    await expect(page).toHaveURL(/\/schedule\?recurrenceFrom=\d+/);
    await expect(page.getByTestId('recurrence-dialog-title')).toBeVisible();
    await expect(page.getByTestId('recurrence-dialog-prefill')).toBeVisible();
    // The amount reached the form control.
    await expect(page.getByTestId('dialog-amount')).not.toHaveValue('');
    await page.getByTestId('dialog-cancel').click();
    await expect(page.getByTestId('recurrence-dialog-title')).toBeHidden();
  });

  test('projects the cash flow of one account', async ({ page }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/schedule');
    await page.getByTestId('projection-compute').click();
    const result = page.getByTestId('projection-result');
    await expect(result).toBeVisible();
    await expect(page.getByTestId('projection-opening')).toContainText(/\d/);
    await expect(page.getByTestId('projection-closing')).toContainText(/\d/);
  });

  test('the agenda groups occurrences and the horizon select bounds them', async ({
    page,
  }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/schedule');
    const occurrences = page.getByTestId('schedule-occurrences-table');
    await expect(occurrences).toBeVisible();
    // The materialised grid always carries rows beyond a one-month
    // horizon (+365 d window), so the group headings render on both
    // sources; overdue is unbounded and upcoming is bounded.
    await expect(
      page.locator('[data-testid^="agenda-group-"]').first(),
    ).toBeVisible();
    // Incoming/outgoing ride with the amount (icon + visible text).
    await expect(occurrences.locator('.direction').first()).toContainText(
      /Incasso|Pagamento|Incoming|Outgoing/,
    );

    // «Tutto» lifts the horizon bound: strictly more rows than the
    // default one-month window (shape-based — the volume accumulates).
    const rows = occurrences.getByTestId('schedule-occurrence-row');
    const before = await rows.count();
    await page.getByTestId('schedule-horizon').click();
    await page
      .locator('mat-option')
      .filter({ hasText: /Tutto|All dates/ })
      .click();
    await expect
      .poll(async () => rows.count())
      .toBeGreaterThan(before);
  });

  test('selecting an agenda item shows the account balance and the forecast; ?horizon= seeds the select', async ({
    page,
  }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    // The deep link WINS over the persisted (fresh-context) default.
    await page.goto('/schedule?horizon=3m');
    await expect(page.getByTestId('schedule-horizon')).toContainText(
      /3 mesi|3 months/i,
    );

    const firstRow = page
      .getByTestId('schedule-occurrences-table')
      .getByTestId('schedule-occurrence-row')
      .filter({ has: page.getByTestId('schedule-record') })
      .first();
    await firstRow.click();
    const context = page.getByTestId('agenda-context');
    await expect(context).toBeVisible();
    await expect(context).toContainText(/Saldo attuale|Current balance/);
    await expect(page.getByTestId('agenda-balance')).toBeVisible();
    await expect(firstRow).toHaveAttribute('data-selected', 'true');

    // The forecast link projects the same account (the shared
    // projection card carries the result).
    await page.getByTestId('agenda-forecast').click();
    await expect(page.getByTestId('projection-result')).toBeVisible();
  });

  test('the calendar view switches, navigates months and opens the day panel (issue #33)', async ({
    page,
  }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/schedule');
    await page.getByTestId('schedule-view-calendar').click();
    const grid = page.getByTestId('calendar-grid');
    await expect(grid).toBeVisible();
    // A Monday-first week: seven weekday headers and full week rows
    // (28–35 cells; shape-based — the month varies).
    await expect(page.locator('.calendar-weekdays th')).toHaveCount(7);
    await expect(page.locator('[data-testid="calendar-day"]')).not.toHaveCount(0);
    // Today is marked exactly once (the default anchor is its month).
    await expect(
      page.locator('[data-testid="calendar-day"][data-today="true"]'),
    ).toHaveCount(1);

    // Navigation: next changes the month title, prev restores it,
    // «Oggi» returns to the current month.
    const title = page.getByTestId('calendar-month');
    const current = (await title.textContent())?.trim() ?? '';
    await page.getByTestId('calendar-next').click();
    await expect(title).not.toHaveText(current);
    await page.getByTestId('calendar-prev').click();
    await expect(title).toHaveText(current);
    await page.getByTestId('calendar-today').click();
    await expect(title).toHaveText(current);

    // Find a day carrying entries: walk forward a few months at most
    // (the fixture seeds November/January, the real source has rows
    // every month — the loop covers both without pinning figures).
    const chipCell = () =>
      page.locator('[data-testid="calendar-day"]:has(.calendar-chip)').first();
    let attempts = 0;
    while ((await chipCell().count()) === 0 && attempts < 6) {
      await page.getByTestId('calendar-next').click();
      attempts++;
    }
    await expect(chipCell()).toBeVisible();
    // Payments and deposits stay distinguishable on the chips.
    await expect(chipCell().locator('.calendar-chip').first()).toHaveAttribute(
      'data-direction',
      /^(in|out)$/,
    );
    await chipCell().click();

    const panel = page.getByTestId('day-panel');
    await expect(panel).toBeVisible();
    await expect(page.getByTestId('day-panel-title')).toContainText(/\d{4}/);
    const entry = panel.getByTestId('day-entry').first();
    await expect(entry).toBeVisible();
    // The shared account filter is live on the calendar too.
    await expect(page.getByTestId('calendar-account-filter')).toBeVisible();
    // The creation affordance is always present.
    await expect(page.getByTestId('day-panel-new')).toBeVisible();

    // Record from the panel when the entry is pending: the row turns
    // recorded after the reload (the volume accumulates runs).
    const recordBtn = entry.getByTestId('schedule-record');
    if ((await recordBtn.count()) > 0) {
      await recordBtn.click();
      await expect(
        page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
      ).toBeHidden({ timeout: 8000 });
      await expect
        .poll(async () =>
          panel.locator('[data-testid="day-entry"][data-status="recorded"]').count(),
        )
        .toBeGreaterThan(0);
    }

    // Closing the panel restores the month view.
    await page.getByTestId('day-panel-close').click();
    await expect(panel).toBeHidden();
  });

  test('the calendar renders on a 900×600 window (issue #33 acceptance)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 600 });
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/schedule');
    await page.getByTestId('schedule-view-calendar').click();
    const grid = page.getByTestId('calendar-grid');
    await expect(grid).toBeVisible();
    // The week headers stay readable (seven columns, none collapsed)
    // and the grid keeps its size inside the scroll wrapper.
    const headers = page.locator('.calendar-weekdays th');
    await expect(headers).toHaveCount(7);
    await expect(headers.first()).toBeVisible();
    const box = await grid.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(300);
    // A day opens its panel at this size too.
    await page.locator('[data-testid="calendar-day"][data-today="true"]').click();
    await expect(page.getByTestId('day-panel')).toBeVisible();
    await expect(page.getByTestId('day-panel-new')).toBeVisible();
  });
});

test.describe('Budgets (Task 011)', () => {
  test('renders the seeded budget: fallback name, plan lines and totals', async ({ page }) => {
    // The ETL seeds the source budget (nameless and dateless) — the
    // seed is once-only (ADR-022), items re-sync wholesale.
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/budget');
    const select = page.getByTestId('budget-select');
    await expect(select).toBeVisible();

    if (REAL_SOURCE) {
      // The real seeded budget has no period: the period header stays
      // away and the note says so. The fixture seeds a second, dated
      // budget («Budget test 2026») which the selector picks first —
      // its chip renders instead.
      await expect(page.getByTestId('budget-period')).toBeHidden();
      await expect(page.getByTestId('budget-period-note')).toContainText(/periodo/i);
    } else {
      await expect(page.getByTestId('budget-period')).toBeVisible();
    }

    // Its five plan lines render (the volume accumulates user rows
    // across runs, so assert the table and its first row, never the
    // exact count); the totals row is there with the plan-only
    // figures (no period → no comparison window → em dashes).
    const table = page.getByTestId('budget-items-table');
    await expect(table).toBeVisible();
    await expect(table.getByTestId('budget-item-row').first()).toBeVisible();
    await expect(page.getByTestId('budget-total-row')).toBeVisible();
  });

  test('creates a budget with a period, adds a plan line and deletes it', async ({ page }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/budget');
    // A unique name: the e2e volume keeps every run's rows.
    const name = `E2E budget ${Date.now()}`;

    await page.getByTestId('budget-new').click();
    await page.getByTestId('budget-dialog-name').fill(name);
    await page.getByTestId('budget-dialog-start').fill('2026-01-01');
    await page.getByTestId('budget-dialog-end').fill('2026-12-31');
    await page.getByTestId('budget-dialog-save').click();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeVisible();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    // Select the new budget through the opened overlay.
    await page.getByTestId('budget-select').click();
    await page.getByRole('option', { name }).click();
    await expect(page.getByTestId('budget-period')).toContainText('2026-01-01');

    // Add a plan line: the row, the comparison note (only rendered
    // once lines exist) and the totals appear.
    await page.getByTestId('budget-item-new').click();
    await page.getByTestId('budget-item-dialog-monthly').fill('42.5');
    await page.getByTestId('budget-item-dialog-save').click();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeVisible();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });
    await expect(page.getByTestId('budget-item-row')).toBeVisible();
    await expect(page.getByTestId('budget-period-note')).toContainText(/mesi/i);
    await expect(page.getByTestId('budget-total-row')).toBeVisible();

    // Delete it through the D11 confirm: the selector loses it and
    // the selection falls back.
    await page.getByTestId('budget-delete').click();
    await expect(page.getByTestId('confirm-dialog')).toBeVisible();
    await page.getByTestId('confirm-accept').click();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });
    await expect
      .poll(async () => (await page.getByTestId('budget-select').textContent()) ?? '')
      .not.toContain(name);
  });
});

test.describe('Investments (Task 012)', () => {
  test('renders the registry, the watchlist, the positions and the portfolio', async ({
    page,
  }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/investments');
    await expect(page.getByTestId('investments-page')).toBeVisible();

    // Portfolio: the source's four positions (two per index; the real
    // SOQ quantities are all zero) render in per-account groups with
    // quote badges and the converted totals.
    await expect(page.getByTestId('portfolio-section')).toBeVisible();
    await expect(page.getByTestId('portfolio-table').first()).toBeVisible();
    await expect(page.getByTestId('position-row').first()).toBeVisible();
    await expect(page.getByTestId('quote-badge').first()).toBeVisible();
    await expect(page.getByTestId('portfolio-total')).toContainText(/\d/);

    // Watchlist: exactly the flagged securities (4 in the real
    // database, 1 in the fixture).
    const watchlist = page.getByTestId('watchlist-table');
    await expect(watchlist).toBeVisible();
    await expect(watchlist.getByTestId('watchlist-row')).toHaveCount(
      REAL_SOURCE ? 4 : 1,
    );

    // Registry: every migrated security (the ETL upsert is
    // idempotent), the search narrows it to one name.
    await expect(page.getByTestId('security-row')).toHaveCount(
      REAL_SOURCE ? 64 : 5,
    );
    await page.getByTestId('securities-search').fill(REAL_SOURCE ? 'MIB' : 'Obbligazione');
    await expect(page.getByTestId('security-row')).toHaveCount(REAL_SOURCE ? 2 : 1);
    await expect(page.getByTestId('security-row').first()).toContainText(
      REAL_SOURCE ? 'MIB' : 'Obbligazione',
    );
    await page.getByTestId('securities-search').fill('');

    // Investment transactions (TRN_INV) render or show their empty
    // state — both are valid answers.
    const txs = page.getByTestId('transactions-table');
    const empty = page.getByTestId('transactions-empty');
    await expect(txs.or(empty).first()).toBeVisible();
  });

  test('creates a position and deletes it through the confirm dialog', async ({
    page,
  }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/investments');
    await expect(page.getByTestId('position-row').first()).toBeVisible();
    const before = await page.getByTestId('position-row').count();

    await page.getByTestId('new-position').click();
    // The security select opens lazily: pick the first option.
    await page.getByTestId('position-dialog-security').click();
    await page.getByRole('option').first().click();
    await page.getByTestId('position-dialog-quantity').fill('2.5');
    await page.getByTestId('position-dialog-save').click();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    // The new row appears (the volume accumulates user rows across
    // runs, so poll the count and take `.last()`).
    await expect
      .poll(async () => page.getByTestId('position-row').count())
      .toBe(before + 1);

    await page
      .getByTestId('position-row')
      .last()
      .getByTestId('position-delete')
      .click();
    await expect(page.getByTestId('confirm-dialog')).toBeVisible();
    await page.getByTestId('confirm-accept').click();
    await expect
      .poll(async () => page.getByTestId('position-row').count())
      .toBe(before);
  });

  test('records a manual price and deletes it', async ({ page }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/investments');
    // The history section defaults to the first security (alphabetical
    // order): its table or empty state, both valid.
    const history = page.getByTestId('history-table');
    const historyEmpty = page.getByTestId('history-empty');
    await expect(history.or(historyEmpty).first()).toBeVisible();

    const rows = () => page.getByTestId('observation-row');
    const before = await rows().count();
    await page.getByTestId('history-new-price').click();
    await page.getByTestId('price-dialog-date').fill('2026-12-26');
    await page.getByTestId('price-dialog-price').fill('123.45');
    await page.getByTestId('price-dialog-save').click();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    // The observation list is date-ordered: the manual price (today)
    // is the last row, carrying the manual badge.
    await expect
      .poll(async () => rows().count())
      .toBe(before + 1);
    await expect(rows().last()).toContainText(/Manuale|Manual/);

    const id = await rows().last().getAttribute('data-id');
    await page
      .locator(`[data-testid="observation-row"][data-id="${id}"]`)
      .getByTestId('observation-delete')
      .click();
    await expect(page.getByTestId('confirm-dialog')).toBeVisible();
    await page.getByTestId('confirm-accept').click();
    await expect
      .poll(async () => rows().count())
      .toBe(before);
  });

  test('charts the price history: gaps note and the table twin (T06)', async ({
    page,
  }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/investments');
    // A manual price makes the history deterministic: the real source's
    // quote rows may be empty on a fresh volume, and the chart (and its
    // gaps note) only render with observations.
    await page.getByTestId('history-new-price').click();
    await page.getByTestId('price-dialog-date').fill('2026-12-27');
    await page.getByTestId('price-dialog-price').fill('99.9');
    await page.getByTestId('price-dialog-save').click();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });

    const chart = page.getByTestId('history-chart');
    await expect(chart).toBeVisible();
    const line = chart.getByTestId('xm-line-chart');
    await expect(line).toBeVisible();
    // The gaps note travels with the chart (it/en).
    await expect(chart.locator('.xm-chart__note')).toContainText(
      /interruzioni|line breaks/i,
    );
    // The table twin lists the same observations; toggling back
    // restores the plot.
    await line.getByTestId('chart-view-toggle').click();
    await expect(line.getByTestId('chart-table')).toBeVisible();
    await line.getByTestId('chart-view-toggle').click();
    await expect(line.getByTestId('chart-svg')).toBeVisible();
  });

  /** Issue #38: the accessible creation path — «Nuovo titolo» from the
   * registry toolbar, the duplicate warning, the new security selected
   * for the chart, a manual price and a position on it, and the
   * portfolio row. Unique name per run (the volume accumulates). */
  test('creates a security from the registry and uses it end-to-end', async ({
    page,
  }) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();

    await page.goto('/investments');
    await expect(page.getByTestId('investments-page')).toBeVisible();

    const rows = () => page.getByTestId('security-row');
    const before = await rows().count();
    const stamp = Date.now().toString();
    const name = `E2E Titolo ${stamp}`;

    // -- creation through the toolbar action ------------------------
    await page.getByTestId('new-security').click();
    await expect(page.getByTestId('security-dialog-name')).toBeVisible();
    await page.getByTestId('security-dialog-name').fill(name);
    await page.getByTestId('security-dialog-symbol').fill(`ET${stamp}`);
    // The quotation currency comes from the owned catalogue: open the
    // lazy select and take the first real option (index 0 is "none").
    await page.getByTestId('security-dialog-currency').click();
    await page.getByRole('option').nth(1).click();
    await page.getByTestId('security-dialog-save').click();
    const snack = () =>
      page
        .locator('.mdc-snackbar, mat-snack-bar-container')
        .filter({ hasText: /Titolo creato|Security created/ });
    await expect(snack().first()).toBeVisible();
    await expect
      .poll(async () => rows().count())
      .toBe(before + 1);

    // The registry search finds it by its unique name.
    await page.getByTestId('securities-search').fill(name);
    await expect(rows()).toHaveCount(1);
    await expect(rows().first()).toContainText(name);
    await page.getByTestId('securities-search').fill('');

    // -- the duplicate warning (warns, never blocks) -----------------
    await page.getByTestId('new-security').click();
    await page.getByTestId('security-dialog-name').fill(name);
    await expect(page.getByTestId('security-dialog-dup')).toBeVisible();
    await page.getByTestId('security-dialog-cancel').click();
    await expect(page.getByTestId('security-dialog-name')).toBeHidden();

    // -- the history section selected the new security: a manual
    // price lands on it (the selection survived the cancelled dialog).
    const observations = () => page.getByTestId('observation-row');
    const obsBefore = await observations().count();
    await page.getByTestId('history-new-price').click();
    await page.getByTestId('price-dialog-date').fill('2026-12-29');
    await page.getByTestId('price-dialog-price').fill('10.5');
    await page.getByTestId('price-dialog-save').click();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });
    await expect
      .poll(async () => observations().count())
      .toBe(obsBefore + 1);

    // -- a position on the new security, through the picker -----------
    const positions = () => page.getByTestId('position-row');
    const posBefore = await positions().count();
    await page.getByTestId('new-position').click();
    await page.getByTestId('position-dialog-security').click();
    await page.getByRole('option').filter({ hasText: name }).click();
    await page.getByTestId('position-dialog-quantity').fill('1');
    await page.getByTestId('position-dialog-save').click();
    await expect(
      page.locator('.mdc-snackbar, mat-snack-bar-container').first(),
    ).toBeHidden({ timeout: 8000 });
    await expect
      .poll(async () => positions().count())
      .toBe(posBefore + 1);
    // The portfolio group shows the new position under its name —
    // NEVER `.last()`: the rows sort by (account-less last, account
    // name, security name, id), so among the account-less rows
    // "E2E…" precedes the ETL's "MIBTEL…" and the new row sits
    // mid-table (the first failing run resolved `.last()` to the
    // MIBTEL row). The unique name is the order-independent handle.
    const newPos = positions().filter({ hasText: name });
    await expect(newPos).toHaveCount(1);

    // -- cleanup, selection-first -------------------------------------
    // The history section renders its rows only while the new
    // security is selected (the selection survives the reloads while
    // the security exists), so the observation goes first. The
    // security row itself has no delete: it stays in the volume.
    const obsId = await observations().last().getAttribute('data-id');
    await page
      .locator(`[data-testid="observation-row"][data-id="${obsId}"]`)
      .getByTestId('observation-delete')
      .click();
    await expect(page.getByTestId('confirm-dialog')).toBeVisible();
    await page.getByTestId('confirm-accept').click();
    await expect
      .poll(async () => observations().count())
      .toBe(obsBefore);

    // -- the acceptance's "correct in Portfolio": the portfolio
    // dashboard lists the position under its name too.
    await page.goto('/portfolio');
    await expect(page.getByTestId('portfolio-page')).toBeVisible();
    await expect(
      page.getByTestId('holding-row').filter({ hasText: name }),
    ).toHaveCount(1);

    // -- the position delete (the positions table needs no selection)
    await page.goto('/investments');
    await expect(page.getByTestId('investments-page')).toBeVisible();
    await newPos.getByTestId('position-delete').click();
    await expect(page.getByTestId('confirm-dialog')).toBeVisible();
    await page.getByTestId('confirm-accept').click();
    await expect
      .poll(async () => positions().count())
      .toBe(posBefore);
  });
});

test.describe('Portfolio (EPIC #3 T05)', () => {
  /** ETL-seeds the owned database and records a position, so the
   * dashboard holds a row on every source: the real export's SOQ and
   * TRN_INV quantities are all zero, and recording a position is the
   * acceptance criterion's "after recording" flow. The real ledger
   * replays zero-quantity keys that hide the fallback rows, so the
   * seed walks the securities until one sticks. The e2e volume
   * accumulates these rows across runs — every assertion below is
   * shape-based, never a count. */
  const seed = async (page: Page) => {
    const etl = await page.request.post('/api/v1/owned/etl', authHeaders());
    expect(etl.ok()).toBeTruthy();
    const list = await page.request.get('/api/v1/owned/securities', authHeaders());
    expect(list.ok()).toBeTruthy();
    const securities = (await list.json()) as Array<{ id: number }>;
    const asOf = new Date().toISOString().slice(0, 10);
    for (const security of securities) {
      const created = await page.request.post('/api/v1/owned/positions', {
        ...authHeaders(),
        data: { security_id: security.id, quantity: 2.5 },
      });
      expect(created.ok()).toBeTruthy();
      const report = (await (
        await page.request.get(`/api/v1/owned/holdings?as_of=${asOf}`, authHeaders())
      ).json()) as { positions: Array<{ security_id: number }> };
      if (report.positions.some((position) => position.security_id === security.id)) {
        return;
      }
    }
    throw new Error('no security produced a held position');
  };

  test('renders the dashboard: summary, quote strip, holdings and totals', async ({
    page,
  }) => {
    await seed(page);

    await page.goto('/portfolio');
    await expect(page.getByTestId('portfolio-page')).toBeVisible();

    // Summary cards over the held position.
    await expect(page.getByTestId('portfolio-summary')).toBeVisible();
    await expect(page.getByTestId('summary-value')).toBeVisible();
    await expect(page.getByTestId('summary-cost')).toBeVisible();
    await expect(page.getByTestId('summary-gain')).toBeVisible();

    // Quote strip: this stack carries no provider env, so the offline
    // note shows (a configured stack names the provider instead).
    await expect(page.getByTestId('quote-strip')).toBeVisible();
    await expect(
      page.getByTestId('quote-offline').or(page.getByTestId('quote-provider')).first(),
    ).toBeVisible();

    // Holdings: the recorded position renders as a row plus the
    // cost-weighted totals row.
    await expect(page.getByTestId('holdings-table')).toBeVisible();
    const rows = page.getByTestId('holding-row');
    await expect(rows.first()).toBeVisible();
    expect(await rows.count()).toBeGreaterThan(0);
    await expect(page.getByTestId('totals-row')).toBeVisible();
    await expect(page.getByTestId('totals-value')).toBeVisible();
  });

  test('expands a row: identity, lots and transaction history', async ({ page }) => {
    await seed(page);

    await page.goto('/portfolio');
    const row = page.getByTestId('holding-row').first();
    await row.getByTestId('expand-button').click();

    await expect(page.getByTestId('detail-row').first()).toBeVisible();
    await expect(page.getByTestId('detail-metadata').first()).toBeVisible();
    // The registry identity: ISIN/MIC when the bundled catalogue
    // resolves the security, the explicit "none" otherwise — never a
    // guess, so all three shapes are valid answers.
    await expect(
      page
        .getByTestId('detail-identity')
        .first()
        .getByTestId('identity-isin')
        .or(page.getByTestId('identity-mic'))
        .or(page.getByTestId('identity-none'))
        .first(),
    ).toBeVisible();
    // Lots and transactions: rows or their empty states, both valid.
    await expect(page.getByTestId('detail-lots').first()).toBeVisible();
    await expect(
      page.getByTestId('lot-row').or(page.getByTestId('lots-empty')).first(),
    ).toBeVisible();
    await expect(page.getByTestId('detail-transactions').first()).toBeVisible();
    await expect(
      page.getByTestId('tx-row').or(page.getByTestId('tx-empty')).first(),
    ).toBeVisible();
    // The deep link into the investments history.
    await expect(page.getByTestId('history-link').first()).toBeVisible();
  });

  test('searches, resets and persists the view preferences', async ({ page }) => {
    await seed(page);

    await page.goto('/portfolio');
    const rows = page.getByTestId('holding-row');
    await expect(rows.first()).toBeVisible();
    const before = await rows.count();

    // Search narrows to the no-results state; the reset restores.
    await page.getByTestId('portfolio-search').fill('zzz-no-match');
    await expect(page.getByTestId('portfolio-no-results')).toBeVisible();
    await page.getByTestId('no-results-reset').click();
    await expect(rows).toHaveCount(before);

    // Show-all-fields: the extra columns appear and the preference
    // survives (ADR-017 write-back — poll the storage, it lags a frame).
    await page.locator('[data-testid="show-all-fields"] input').check();
    await expect(page.getByTestId('sort-cost')).toBeVisible();
    await expect
      .poll(async () =>
        page.evaluate(() => window.localStorage.getItem('portfolio.showAllFields')),
      )
      .toBe('true');

    // The auto-refresh toggle persists too.
    await page.locator('[data-testid="auto-refresh"] input').check();
    await expect
      .poll(async () =>
        page.evaluate(() => window.localStorage.getItem('portfolio.autoRefresh')),
      )
      .toBe('true');
  });

  test('refreshes quotes and reports the outcome', async ({ page }) => {
    await seed(page);

    await page.goto('/portfolio');
    await page.getByTestId('refresh-button').click();
    // A fresh volume carries no provider mapping → the "nothing to
    // refresh" snackbar (it/en); a mapped stack reports outcome counts.
    await expect(
      page
        .locator('mat-snack-bar-container')
        .filter({ hasText: /aggiornare|refresh/i })
        .first(),
    ).toBeVisible();
  });

  test('adapts to a phone viewport', async ({ page }) => {
    await seed(page);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/portfolio');
    await expect(page.getByTestId('portfolio-page')).toBeVisible();
    await expect(page.getByTestId('holdings-table')).toBeVisible();
    // The scroll wrapper keeps the table usable on narrow viewports:
    // the table keeps its min-width instead of squashing the columns.
    await expect(page.locator('.table-scroll')).toBeVisible();
    const width = (await page.getByTestId('holdings-table').boundingBox())?.width ?? 0;
    expect(width).toBeGreaterThanOrEqual(700);
  });

  test('charts the history: period switch, account scope, table twin (T06)', async ({
    page,
  }) => {
    await seed(page);

    await page.goto('/portfolio');
    const chart = page.getByTestId('portfolio-chart');
    await expect(chart).toBeVisible();
    // The history loads and the line chart replaces the spinner (the
    // grid always carries points — the values may stay null, which is
    // the honest shape, so the host renders either way).
    await expect(page.getByTestId('portfolio-line-chart')).toBeVisible();

    // Period switch: the active pill moves and the preference persists
    // (ADR-017 write-back — poll the storage, it lags a frame). The
    // window set is the issue's: 1W / 1M / 3M / 6M / YTD / 1Y / 5Y /
    // Max — the first pill (1W) switches to a day window.
    const periods = chart.getByTestId('chart-period');
    await expect(periods).toHaveCount(8);
    await periods.nth(0).click();
    await expect(periods.nth(0)).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(async () =>
        page.evaluate(() => window.localStorage.getItem('portfolio.chartPeriod')),
      )
      .toBe('"1w"');

    // The chart's own account scope (the "all" entry is the default).
    await expect(chart.getByTestId('chart-account')).toBeVisible();

    // The table twin lists the same dates; toggling back restores the
    // plot (two series → the legend is there too).
    const line = page.getByTestId('portfolio-line-chart');
    await expect(line.getByTestId('chart-legend')).toBeVisible();
    await line.getByTestId('chart-view-toggle').click();
    await expect(line.getByTestId('chart-table')).toBeVisible();
    await line.getByTestId('chart-view-toggle').click();
    await expect(line.getByTestId('chart-svg')).toBeVisible();
  });
});

test.describe('Auth (Task 013)', () => {
  test('gates the app behind the login page', async ({ page }) => {
    test.skip(!token, 'auth disabled on this stack (blank XMONEY_AUTH_PASSWORD)');

    // Drop the seeded session for this page context: init scripts run
    // in registration order, so this removal lands after the seed. The
    // sessionStorage flag keeps later navigations (the post-login one)
    // from wiping the session the login itself persisted.
    await page.addInitScript(() => {
      if (!sessionStorage.getItem('xm-unseeded')) {
        sessionStorage.setItem('xm-unseeded', '1');
        window.localStorage.removeItem('xmoney.session');
      }
    });

    // The guard redirects the dashboard to the login page.
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByTestId('login-page')).toBeVisible();
    await expect(page.getByTestId('login-password')).toHaveAttribute('type', 'password');

    // Wrong password: the error shows and the field clears.
    await page.getByTestId('login-password').fill('sbagliata');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('login-error')).toBeVisible();
    await expect(page.getByTestId('login-password')).toHaveValue('');

    // Correct password: the dashboard loads.
    await page.getByTestId('login-password').fill(PASSWORD);
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('overview-page')).toBeVisible();

    // The shell's settings menu logs out back to the login page.
    await page.getByTestId('settings-menu-trigger').click();
    await page.getByTestId('menu-logout').click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByTestId('login-page')).toBeVisible();
  });
});

test.describe('Context menu (issue #39 — web scoping)', () => {
  test('right-click over register rows leaves the browser menu in charge', async ({ page }) => {
    await page.goto('/transactions');
    await expect(page.getByTestId('transaction-row').first()).toBeVisible();
    const row = page.getByTestId('transaction-row').first();

    // Web bundle: IS_DESKTOP false — the XMoney row menu must NOT open
    // (the anchor gate is inert; the native menu takes over).
    await row.click({ button: 'right' });
    await expect(page.getByTestId('tx-edit')).toBeHidden();

    // The icon-button menu (the same per-row menu) still works.
    await row.getByTestId('tx-actions').click();
    await expect(page.getByTestId('tx-edit')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tx-edit')).toBeHidden();
  });

  test('right-click over accounts rows stays native too', async ({ page }) => {
    await page.goto('/accounts');
    await expect(page.getByTestId('account-row').first()).toBeVisible();
    const row = page.getByTestId('account-row').first();

    await row.click({ button: 'right' });
    await expect(page.getByTestId('account-ctx-edit')).toBeHidden();

    // The icon-button path is unaffected (the dialog, not the menu).
    await row.getByTestId('account-edit').click();
    await expect(page.getByTestId('account-dialog-title')).toBeVisible();
  });
});
