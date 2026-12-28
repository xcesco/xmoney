# Application shell & layout

Task 005 · `frontend/src/app/app.{ts,html,scss}` · shell metrics as
tokens (`--xmoney-sidebar-width`, `--xmoney-z-*`, breakpoints).

## Structure

```
┌──────────────┬──────────────────────────────────────────────┐
│  brand       │  top bar: [collapse] breadcrumbs  [search]   │
│              │                     [spacer] [theme] [menu]  │
│  SEZIONI     ├──────────────────────────────────────────────┤
│  Dashboard   │                                              │
│  Conti       │              <router-outlet>                 │
│  Movimenti   │              (lazy-loaded pages)             │
│  …           │                                              │
│  STRUMENTI   ├──────────────────────────────────────────────┤
│  Esplora DB  │  footer: version · tagline                   │
└──────────────┴──────────────────────────────────────────────┘
```

- **Sidebar** (`mat-sidenav`, `data-testid="sidebar"`): brand header,
  a *Sezioni* group (Dashboard · Conti · Movimenti · Investimenti ·
  Scadenzario · Budget · Report · Impostazioni) and a *Strumenti*
  group (Esplora database, and — dev builds only — UI Gallery).
  Items come from `core/nav-items.ts` (`MAIN_NAV_ITEMS` /
  `TOOLS_NAV_ITEMS`): one table of `{id, route, icon, labelKey}`
  drives the rail, the breadcrumbs and the mobile drawer, so adding a
  section is one entry plus a route.
- **Top bar**: sticky, 64 px, surface colour, z-index token. Contains
  the collapse toggle (desktop) / hamburger (mobile), the breadcrumb
  trail (`Home › <section>`, updated from router events; omitted on
  the dashboard), the **global-search provision** (a wired-looking
  pill input, `data-testid="global-search"` — the provision for
  Tasks 006+, no search logic yet), the theme cycle button and the
  settings menu (theme shortcuts + link to Impostazioni).
- **Content column**: `router-outlet` inside `.content`
  (max-width 1440 px, token padding); placeholder sections
  (`pages/placeholder/`) announce their future task with a badge +
  empty state — no invented content.
- **Footer**: version + tagline, both from i18n.

## Sidebar states (three, all tested)

| State | When | How |
|---|---|---|
| **Extended** | desktop, `collapsed = false` | 264 px rail with labels |
| **Icons-only** | desktop, `collapsed = true` | same drawer open at 72 px: `--mat-sidenav-container-width` swaps to `--xmoney-sidebar-collapsed-width` and `.is-collapsed` hides labels/brand, centres icons; collapsed items keep `matTooltip` + `aria-label` so they stay navigable |
| **Overlay drawer** | ≤ 959.98 px | `mat-sidenav mode="over"`, backdrop click or navigation closes it (`mobileOpen` signal) |

The collapsed state is persisted (`xmoney.sidebar` in
`localStorage`); the mobile open state is session-only.

**Material pitfalls encoded here** (see also CLAUDE.md):
`MatSidenav` has *no width input* — the width is the container custom
property; and `MatDrawerContainer.updateContentMargins()` only fires
on drawer toggle/mode changes, so the shell watches the width-driven
signals (`collapsedStyle`, `sidenavOpened`) and nudges the container
from a microtask. The 960 px boundary is mirrored in TypeScript
(`MOBILE_QUERY`) because CSS media queries cannot read custom
properties; the canonical values stay in `$breakpoints`.

## Responsive behaviour (desktop-first)

- **≥ 960 px**: side drawer; collapse toggle collapses to the rail.
- **< 960 px**: overlay drawer + hamburger; the sidebar is always
  extended inside the overlay; navigation auto-closes it.
- **< 600 px**: the search pill and the breadcrumb trail hide
  (global-styles media query) — the hamburger, the theme cycle and
  the settings menu remain, so every function stays reachable.
- Breakpoints: 600 / 960 / 1280 px (`$breakpoints`).

## Accessibility

- Every icon-only control (collapsed rail items, top-bar buttons)
  carries `matTooltip` **and** `aria-label`; the breadcrumb current
  node is `aria-current="page"`.
- Focus: `--xmoney-focus-ring` (2 px primary) on every interactive
  element; keyboard order follows DOM order (rail → top bar →
  content); the overlay drawer traps focus through Material's
  sidenav and closes on backdrop click / Escape.
- Contrast: light-theme semantic colours are AA-contrast variants of
  the brand hues (≥ 4.5:1 body text on white); dark-theme neons on
  `#0B1120` exceed it as well. Verified by eye on the screenshots and
  by the gallery's palette section (swatches name their tokens).
- `xm-loading` is `role="status"`, `xm-error-state` is `role="alert"`.
- The theme bootstrap script in `index.html` sets the root class
  before first paint: no light→dark flash for dark/system users.