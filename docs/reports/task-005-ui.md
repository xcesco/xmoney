# Task 005 — UI Design System & Application Shell — final report

**Scope.** The visual identity, a centralised design system and the
application shell as the reusable base for Tasks 006–014: **no
financial features, no business logic, no API/database changes**.
Task identifier assigned: **005** (the former Tasks 005–013 were
renumbered 006–014 across the docs before this work began).

Related: [docs/ui-ux/](../ui-ux/README.md) (design system, layout,
decision log, screenshots),
[ADR-015](../architecture/decisions.md),
[ROADMAP](../ROADMAP.md).

## 1. Activities performed

1. **Design tokens** — `frontend/src/styles/_tokens.scss`: SCSS maps
   for the brand palette and the light/dark semantic sets, plus
   mode-independent space/radii/elevation/type-scale/weights/motion/
   z-index/sidebar metrics/breakpoints; two mixins
   (`xm-static-tokens`, `xm-color-tokens($mode)`) emit them as
   `--xmoney-*` custom properties from `:root` / `html.dark-theme`.
   `styles.scss` re-tunes Material's `--mat-sys-*` from the same maps
   and keeps the legacy `--xmoney-accent/ok/warn` aliases.
2. **Theme system** — `core/settings.service.ts`: `themeMode` =
   light/dark/**system** with a live `prefers-color-scheme` listener;
   `darkTheme` computed signal; persistence in `localStorage`
   (`xmoney.theme`); pre-paint bootstrap in `index.html` (no flash).
   Three entry points: top-bar cycle button, settings menu, radio
   group in Impostazioni.
3. **Generic UI components** — `frontend/src/app/ui/`: `xm-badge`,
   `xm-amount` (locale-aware `Intl.NumberFormat`, `null` → em dash),
   `xm-delta` (percent/absolute, signed), `xm-empty-state`,
   `xm-loading`, `xm-error-state`; one tone vocabulary
   (`$tone-tokens` ↔ `ui/tone.ts`, `toneFromSign()`). Zero financial
   logic: formatting and tone derivation only.
4. **Navigation & shell** — `core/nav-items.ts` (one table drives
   rail, breadcrumbs, drawer), `core/sidebar.service.ts` (persisted
   collapsed state), `app.{ts,html,scss}`: collapsible sidebar
   (extended 264 px / icons-only 72 px rail / phone overlay drawer),
   sticky top bar with breadcrumbs, global-search provision, theme
   cycle, settings menu; footer with version. Unimplemented sections
   render `pages/placeholder/` (badge + empty state, no invented
   content); `app.routes.ts` wires Dashboard · Conti · Movimenti ·
   Investimenti · Scadenzario · Budget · Report · Impostazioni +
   Esplora database + UI Gallery.
5. **UI Gallery** — `pages/gallery/`: every token, tone, component,
   state and provision (dialog, snackbar) on one page; sidebar link
   dev-only (`isDevMode()`), route always on.
6. **Fonts & icons** — self-hosted Roboto variable (400–700) and
   Material Symbols in `frontend/public/fonts/` with `@font-face` +
   preload (the nginx image has no fonts and Material names `Roboto`
   with no fallback).
7. **i18n** — both dictionaries extended for shell, gallery, tones
   and placeholders (`TranslationKey` parity still compile-enforced).
8. **Budgets** — `angular.json` initial budget 600 kB warn / 1 MB
   error (the shell + Material exceed the old 500 kB warn line).
9. **Docs & captures** — `docs/ui-ux/{README,design-system,layout,
   design-decisions}.md`, ADR-015, README/AGENTS/CLAUDE/overview/
   coverage-matrix updates, `tests/e2e/capture.mjs` and seven
   screenshots in `docs/ui-ux/screenshots/`.
10. **Tests** — `app/spec/ui` vitest suites extended (settings theme
    modes, shell behaviour, generic components); e2e shell suite
    (navigation, collapse-to-rail width, phone overlay, theme cycle,
    gallery, zero console errors across five routes).

## 2. Design decisions

Summary — the full log with rejected alternatives is
[design-decisions.md](../ui-ux/design-decisions.md), architecture-level
framing in ADR-015:

- Tokens as CSS custom properties emitted from SCSS maps (runtime
  theme switch = one class flip; components never embed literals).
- Neon accents are the dark-theme references; the light theme uses
  AA-contrast tonal variants of the same hues; the glow is discrete
  (active nav items, key figures).
- Material as engine: `mat.theme()` baselines re-tuned via
  `--mat-sys-*` overrides so Material surfaces match XMoney chrome.
- Desktop collapse = width swap with the drawer **open** (icons-only
  rail), because `MatSidenav` has no width input and
  `updateContentMargins()` only fires on toggle/mode change.
- Dev-only gallery *link*, always-on gallery *route*.
- Self-hosted fonts (offline LAN; no external provider).
- Breadcrumbs derived from the route table, not per-page inputs.
- Placeholders instead of blank routes; search as a provision.

## 3. Tests executed and results

| Suite | Command | Result |
|---|---|---|
| Angular unit (vitest) | `docker run --rm -v "$PWD/frontend:/w" -w /w node:22-bookworm-slim sh -c "npx ng test"` | **46 passed / 6 files** (settings theme modes incl. OS-follow and persistence, shell collapse/theme/breadcrumbs, generic components incl. locale formatting) |
| Playwright e2e | `docker compose --profile e2e build xmoney-e2e && … run --rm xmoney-e2e` | **14 passed** (incl. collapse-to-rail width assertion, phone overlay drawer, gallery dialog/snackbar, **zero console errors** on `/`, `/accounts`, `/explorer`, `/settings`, `/ui-gallery`) |
| Rust workspace | `cargo test --workspace` (container, cached volume) | **68 passed** — unchanged by this task (no Rust edits); re-run to keep the claim honest |
| Production build | `npx ng build` (container) | clean, inside the 600 kB/1 MB budgets |
| Smoke | `scripts/smoke.sh` | **26 passed, 0 failed** (source checksum unchanged) |

## 4. Acceptance verification (Task 005 spec, 13 sections)

1. **Identity + DS + shell as reusable base, no financial logic** —
   tokens + `app/ui/` + shell only; pages carry data facts, not logic. ✅
2. **Task identifier 005; renumbering 006–014** — ROADMAP, docs and
   placeholder notes all use the new numbering. ✅
3. **Palette** — `#0B1120`/`#182235`/`#2DD4BF`/`#A78BFA`/`#34D399`/
   `#FB7185` (dark) and `#F5F7FA`/`#FFFFFF`/`#0F172A` (light) are the
   token maps verbatim; light adds AA tonal variants (documented). ✅
4. **Angular + Material + CDK + Material Symbols + custom properties
   + tokens; versions kept** — no dependency added or bumped;
   Material Symbols and Roboto self-hosted. ✅
5. **Centralised DS with generic amount/percentage/delta components** —
   `xm-amount`, `xm-delta`, `xm-badge` (+ states) in `app/ui/`. ✅
6. **light/dark/system themes, persisted selector** — radio group +
   menu + cycle button; `localStorage`; live OS follow. ✅
7. **Shell: collapsible sidebar (extended + icons-only), minimal top
   bar, breadcrumbs, settings menu, theme selector, search provision,
   eight nav items** — all present (placeholders allowed for the
   financial sections). ✅
8. **Responsive desktop-first, breakpoints, a11y/contrast/focus/
   keyboard** — 600/960/1280 px; overlay drawer < 960 px; search +
   crumbs hidden < 600 px; focus ring, tooltips/aria-labels on icon-
   only controls, `role=status/alert`, AA contrast both themes. ✅
9. **UI Gallery in development mode** — dev-only link, always-on
   route; showcased in e2e. ✅
10. **`docs/ui-ux/` with README, design-system, layout,
    design-decisions, screenshots/** — all five entries exist. ✅
11. **Verification: compiles, renders, themes, responsive, a11y, no
    console errors, Docker, screenshots** — production build clean;
    e2e console-error assertion; seven recaptured screenshots after
    the Roboto fix. ✅
12. **Exclusions** — no financial dashboard/charts/reports/demo
    financial data/business logic; no REST/DB changes (the shell reads
    nothing but the existing overview API); no external providers. ✅
13. **Recognisable identity + documented reusable DS + responsive
    shell + theme system + gallery** — delivered and documented. ✅

## 5. Residual issues & known quirks

- **Global search is gone from the shell** — the provision had no
  index behind it; the top bar no longer renders any search box or
  icon (§6). A future global search gets a fresh design.
- **The gallery link is hidden in production builds** by design; the
  route still resolves, so e2e and bookmarks work.
- **`--xmoney-breakpoint-*` tokens are mirrors**: CSS media queries
  cannot read custom properties, so the shell repeats 960 px in
  TypeScript (`MOBILE_QUERY`); the SCSS map stays canonical.
- **Light-theme neons are tonal variants**, not the spec neons —
  deliberate (contrast); recorded in design-decisions D2.
- **Budgets**: the initial bundle sits near the 600 kB warn line;
  future pages should keep per-component styles under their 4 kB
  budget (the budget measures compiled CSS).
- **Screenshots need the e2e image** — `capture.mjs` ships inside
  `tests/e2e/`, which the image COPYs: rebuild the e2e image after
  editing the capture script.

## 6. Post-task follow-up (user request)

**Global search removed from the top bar**: the provision's text box
was dead weight on every page (phone feedback). It was first hidden
behind an icon toggle, then removed outright — the top bar now
carries only navigation, breadcrumbs, theme cycle and settings.
Pinned by vitest (neither `global-search` nor its toggle exists);
the shell screenshots were recaptured.

**Thousands separator (phone feedback, 2026-12-26).** The user noticed
that some amounts rendered without the thousands separator (`7392,68 €`
next to `26.346,85 €`): the it-IT CLDR pattern deliberately leaves
4-digit integers ungrouped, and `minimumGroupingDigits` does not
override it. `AmountComponent` and `DeltaComponent` now pass
`useGrouping: true` (the `'always'` enum is not in the TS lib target,
but V8/Node group 4-digit values with the boolean too), so every
amount groups consistently in both locales.

**Apostrophe separator (same feedback round, user decision).** The
user asked for `'` as the thousands separator (Swiss-Italian style,
`7'392,68 €`). `it-CH` would produce it but also flips the decimal to
`.`, so the fix is `ui/format.ts` → `regroup(formatted, locale)`,
which swaps the locale's grouping character (`.` in it-IT, `,` in
en-GB) for an apostrophe after formatting — decimals are untouched.
Pinned by vitest for both locales; screenshots recaptured.

**Sidebar highlight after programmatic navigation (phone feedback,
2026-12-26).** Clicking «Movimenti del conto» on an account row
navigates with `router.navigate()` — and under zoneless change
detection `routerLinkActive` went stale: the sidebar kept no active
item (fresh loads and sidebar clicks worked, the deep link did not).
The shell now derives the highlight from a signal
(`App.activeSegment`, written by the existing `NavigationEnd`
subscription next to the breadcrumb) and binds
`[class.active]` in the template; `RouterLinkActive` is gone from the
shell. Pinned by a vitest case (programmatic `router.navigate`) and
an e2e assertion on the deep-link test.

## 7. How to verify

```bash
docker compose up -d --build          # build + start (http://192.168.1.65:8080)
scripts/smoke.sh                      # 26 probes + source checksum

# Angular unit tests
docker run --rm -v "$PWD/frontend:/w" -w /w node:22-bookworm-slim sh -c "npx ng test"

# e2e (rebuild first: the image COPYs tests/e2e/)
docker compose --profile e2e build xmoney-e2e
docker compose --profile e2e run --rm xmoney-e2e

# Recapture the documentation screenshots
docker compose --profile e2e run --rm \
  -v "$PWD/docs/ui-ux/screenshots:/out" xmoney-e2e node capture.mjs
```

In the browser: open the app, use the sidebar toggle to collapse the
rail, the top-bar theme button (or Impostazioni → Tema) to cycle
light/dark/system, and `/ui-gallery` (dev builds: *Strumenti → UI
Gallery*) to review the design system.