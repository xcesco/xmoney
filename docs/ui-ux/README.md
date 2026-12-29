# UI / UX documentation

Task 005 delivered the **visual identity, the design system and the
application shell** — the reusable base every financial task (006–012)
builds on. This folder is its documentation:

| Document | Contents |
|---|---|
| [design-system.md](design-system.md) | Tokens (colour, type, space, radius, elevation, motion, z-index), the tone system, the generic UI components, fonts and icons, the Material theming strategy |
| [layout.md](layout.md) | The application shell: sidebar (extended / icons-only / mobile overlay), top bar, breadcrumbs, search provision, footer, breakpoints, accessibility |
| [design-decisions.md](design-decisions.md) | The UI-local decision log (what was chosen, what was rejected, why) |
| [screenshots/](screenshots/) | Reference captures: light/dark desktop, collapsed rail, UI gallery (incl. the institution-icons section), phone overlay drawer — **local-only** (gitignored: they show the live stack's real accounts and balances) |

Architecture-level decisions live in
[`docs/architecture/decisions.md`](../architecture/decisions.md) (ADR-015);
the task report is [`docs/reports/task-005-ui.md`](../reports/task-005-ui.md).

## Consulting the interface

The stack is published by nginx on a single port (`.env`: `XMONEY_BIND`,
`XMONEY_PORT` — on this machine `192.168.1.65:8080`):

```bash
docker compose up -d --build     # build + start
scripts/smoke.sh                 # endpoint probes + source checksum
```

Then open **http://192.168.1.65:8080** (or `http://localhost:8080`):

- the **shell** — sidebar navigation (Dashboard, Conti, Movimenti,
  Investimenti, Scadenzario, Budget, Report, Impostazioni + the tool
  group), top bar with breadcrumbs, global-search provision, theme cycle
  and settings menu;
- **Impostazioni → Tema / Theme** switches light / dark / **system**
  (follows the OS preference); the choice persists in `localStorage`
  (`xmoney.theme`) and is applied before first paint (no flash);
- the sidebar toggle (top-left) collapses the desktop sidebar to the
  **icons-only rail** and back; below 960 px the sidebar becomes an
  overlay drawer behind a hamburger button;
- the **UI Gallery** (`/ui-gallery`, listed under *Strumenti* only in
  development builds) showcases every token, component and state —
  the fastest way to review the design system in a browser.

Language (Italian / English) and theme mode are set in **Impostazioni**
and persisted locally (`xmoney.language`, `xmoney.theme`,
`xmoney.sidebar`).

All interface preferences go through one mechanism — a storage port
(`UiStorage`, ADR-017) plus `UiPreferencesService.persistedSignal()` —
so they survive reloads and a future desktop build can swap `localStorage`
for a native store without touching consumers. Page-level settings use
it too: the accounts page's *hide closed* filter persists as
`accounts.hideClosed` (the search box stays ephemeral).

Operations that **change an entity's state** always open the generic
confirmation dialog first (`ConfirmService` / `xm-confirm-dialog`,
design decision D11): tone badge with an icon, question, message,
«Annulla» + «Conferma» — cancel sends nothing. The accounts page
routes close and reopen through it, the transactions register routes
every status change and split removal through it; the UI Gallery
showcases it.

## Screenshots

| File | What it shows |
|---|---|
| `shell-light.png` | Desktop shell, light theme, extended sidebar |
| `shell-dark.png` | Desktop shell, dark theme |
| `shell-collapsed.png` | Icons-only rail (collapsed desktop sidebar) |
| `gallery-dark.png` | UI Gallery, dark theme (full page) |
| `gallery-light.png` | UI Gallery, light theme (full page) |
| `gallery-banks.png` | The institution-icons section (Task 015): catalogue grid, mode/size/colour controls |
| `gallery-entities.png` | The entity-pictograms section (Task 016): catalogue grid with filters, colour modes, sizes and logo combinations |
| `shell-mobile.png` | Phone viewport, overlay drawer closed |
| `shell-mobile-nav.png` | Phone viewport, overlay drawer open |
| `accounts-light.png` | Accounts page (Task 006), light theme: kind groups, currency subtotals, computed balances |
| `accounts-dialog.png` | Accounts create/edit dialog (reactive form) |
| `accounts-confirm.png` | The generic confirmation dialog (close-account rule, D11) |
| `transactions-light.png` | Transactions register (Task 007), light theme: filter toolbar (full-width account filter first), register with status badges, memo sub-lines and transfer links, pager |
| `transactions-mobile.png` | The register on a phone viewport: scroll wrapper, full-width account filter, memo sub-lines |
| `transactions-splits.png` | The splits dialog (live total, add form, per-row remove) |
| `transactions-confirm.png` | The confirmation dialog for a status change (D11 rule) |
| `portfolio-light.png` | Portfolio dashboard (EPIC #3), light theme, full page: summary cards with the comparable-positions chip, quote strip with the freshness counts, the 8-period history chart (market value vs invested cost, synthetic seed), filters and the holdings table with per-row quote chips and the cost-weighted totals row |
| `portfolio-dark.png` | The same dashboard, dark theme (full page) |
| `portfolio-mobile.png` | The dashboard on a phone viewport (full page): stacked cards, wrapped period pills, scrollable holdings table |
| `investments-chart.png` | The investments page's per-security price history (EPIC #3 T06): the synthetic price path with the gaps note and the table twin |

Recapture after UI changes (the e2e image mounts the screenshots
directory):

```bash
docker compose --profile e2e run --rm \
  -v "$PWD/docs/ui-ux/screenshots:/out" xmoney-e2e node capture.mjs
```