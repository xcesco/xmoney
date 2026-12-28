# UI design decisions

Task 005 · the UI-local log of choices made while building the design
system and the shell. Architecture-level framing is
[ADR-015](../architecture/decisions.md); the spec is the task brief
("XMoney — UI Design System & Application Shell", 13 sections).
Each entry: context → decision → rejected alternatives.

## D1 — Material Design 3 as the engine, custom skin on top

**Context.** The app must look like a designed product, not a default
Material demo, yet reuse accessibility, motion and component quality.
**Decision.** Angular Material 21 with two `mat.theme()` passes (cyan
/ violet baselines) re-tuned by overriding `--mat-sys-*` from the same
`$brand`/`$light`/`$dark` maps that emit the `--xmoney-*` tokens.
**Rejected.** (a) Hand-rolled component library: re-implements
a11y/overlay/dialog machinery for no visual gain; (b) a separate
design-token package (Style Dictionary etc.): one Angular app, one
consumer — a SCSS map plus emitted custom properties is the whole
toolchain, and Docker-only hosts keep the build simple.

## D2 — Neon accents as dark-theme references, tonal variants for light

**Context.** The brief mandates neon accents (teal `#2DD4BF`, violet
`#A78BFA`, emerald, rose) on a dark base *and* a light theme with
`#0F172A` text. Neon on white fails contrast (teal-400 on white ≈
1.9:1); neon-everywhere on dark glows too much.
**Decision.** One hue family, two semantic sets: dark uses the neons
verbatim; light uses AA-contrast tonal variants of the same hues
(teal-700 `#0F766E` ≈ 4.8:1 on white, violet-700, emerald-700,
rose-700, amber-700). The glow (`--xmoney-glow`, `color-mix` with a
per-mode alpha) is reserved for active nav items and key figures.
**Rejected.** (a) Neons in both themes: unreadable light theme; (b)
desaturating the neons globally: loses the identity the brief asks
for.

## D3 — Tokens as CSS custom properties emitted from SCSS maps

**Context.** Themes must switch at runtime (light/dark/system) without
a rebuild, and components must never embed literals.
**Decision.** `styles/_tokens.scss` holds SCSS maps; two mixins emit
`--xmoney-*` custom properties (static set on `:root`, colour set per
theme on `:root` / `html.dark-theme`). Components consume variables;
the theme switch is a class toggle on `<html>`.
**Rejected.** (a) SCSS `@each` per theme with class-based overrides in
every component: specificity fights and duplicated declarations; (b)
runtime JS theme engine: the DOM already supports the cascade — one
class flip is enough and costs nothing.

## D4 — `system` theme mode with live OS following

**Context.** The brief requires light/dark/**system** with a persisted
selector.
**Decision.** `themeMode: 'light' | 'dark' | 'system'`; `system` keeps
a `matchMedia('(prefers-color-scheme: dark)')` listener so the OS flip
applies live; `darkTheme` is a computed signal; a pre-paint bootstrap
script in `index.html` applies the stored mode before first paint.
Legacy stored values (`'dark'`/`'light'` from pre-005 builds) migrate
to the same semantics. **Rejected.** A pure initial-read implementation
(the user would need a reload to follow the OS).

## D5 — Icons-only rail = width swap, not a closed drawer

**Context.** `MatSidenav` has no width input; the brief asks for
extended + icons-only compact + mobile overlay.
**Decision.** The desktop drawer is *always open*; "collapsed" swaps
`--mat-sidenav-container-width` to 72 px and hides labels via
`.is-collapsed`; the container's content margins are nudged
(`updateContentMargins()` from a microtask) because Material only
recomputes them on toggle/mode changes. Collapsed items keep
tooltips + `aria-label`. **Rejected.** (a) Closing the drawer on
collapse: loses the rail the brief asks for and makes the toggle a
show/hide; (b) a second sidenav instance: two drawers to keep in sync.

## D6 — Dev-only gallery link, always-on route

**Context.** The gallery is a development instrument; production users
should not see a "components" page in navigation, but e2e and
bookmarks must still reach it.
**Decision.** `TOOLS_NAV_ITEMS` entries carry `devOnly`; `app.ts`
filters the nav list by `isDevMode()`; the route is registered
unconditionally. e2e asserts nine nav links in the production build
and navigates to `/ui-gallery` directly. **Rejected.** Gating the
route too (a production 404 for a documented page) or showing the
link always (navigation noise for end users).

## D7 — Self-hosted Roboto + Material Symbols

**Context.** The nginx image ships static files only; no Google Fonts
CDN call is acceptable (offline LAN, and the brief excludes external
providers). Material's typography tokens name `Roboto` **with no
fallback**: an un-hosted face renders serif (observed in the first
screenshot batch).
**Decision.** `roboto-latin.woff2` (variable 400–700, latin subset,
43 KB) and the Material Symbols variable font live in
`frontend/public/fonts/`, declared with `@font-face` + `font-display:
swap` and preloaded in `index.html`. **Rejected.** CDN links (offline
host, external provider); system font stack (Material would still
ask for Roboto; identity would drift per OS).

## D8 — Breadcrumbs derive from the route table, not from pages

**Context.** The top bar needs a breadcrumb trail for every section
without each page declaring one.
**Decision.** `CRUMB_LABEL_KEYS` maps nav ids to i18n keys; `App`
derives the current crumb from `router.url` on `NavigationEnd`. The
dashboard (the home node) shows no trail. **Rejected.** Per-page
crumb inputs (every placeholder would need plumbing for one label).

## D9 — Placeholder sections instead of empty routes

**Context.** Eight nav destinations exist from day one; the financial
content arrives with Tasks 006–012, and the no-invented-data rule
forbids demo figures.
**Decision.** Each unimplemented route renders `PlaceholderComponent`
with a badge naming the future task and an empty state — the shell
feels complete today and gets honest later. **Rejected.** Blank
pages (the rail would look broken) or demo data (forbidden).

## D10 — Global search is a provision, not a feature

**Context.** The brief lists "global search provision" without
behaviour; the search index (accounts, payees, categories…) belongs
to Tasks 006+.
**Decision.** A styled, focusable, labelled input in the top bar with
a `data-testid`, hidden below 600 px; no logic attached. **Rejected.**
Wiring a premature search over the API (scope creep into 006/007) or
omitting the slot (the top bar would need a re-layout later).

## D11 — State-changing operations always confirm

**Context.** Operations that alter the state of an entity — closing
an account today, deleting a transaction or a budget item later —
deserve one consistent affordance, and the app may become a desktop
application where a mis-click is harder to undo.
**Decision.** A generic `ConfirmDialogComponent` in the UI kit
(`xm-confirm-dialog`: tone badge with a Material Symbols icon,
question title, explanation message, «Annulla» + «Conferma» actions)
opened through `ConfirmService.confirm()`, which resolves `true` only
on an explicit accept — cancel and backdrop dismissal both yield
`false` and send nothing. The accounts page routes *close* and
*reopen* through it (warning-tone `archive` icon vs positive-tone
`unarchive`); the UI Gallery showcases the dialog. Labels default to
`common.confirm`/`common.cancel` and can be overridden per call
(e.g. «Chiudi conto»). **Rejected.** Per-page confirm dialogs
(inconsistent styling, one rule re-implemented N times) and inline
undo snackbars (the no-invented-history rule keeps close
non-destructive anyway — but the confirmation stays, per the user's
rule).

## D12 — Institution logos come from a local catalogue; nothing is inferred (Task 015)

**Context.** The reference package ships 23 institutions with logos in
three variants, an alias-rich registry and deliberately **unverified**
ABIs. Pages (accounts, register filters, later dashboard/investments)
need the same logo machinery, and historic labels («BANCO POSTA 11»,
«POSTA CLIK») must not silently attach to the wrong current subject.
**Decision.** A single `FinancialInstitutionsService` over a frontend
copy of the package registry resolves labels (id → normalised
name/alias equality → *unambiguous* whole-word containment only);
`xm-institution-icon` renders the three modes, tinting monochrome/
compact via a CSS mask so both themes stay legible. Unknown labels,
cash accounts and `null` degrade to the generic pictogram — absence
of a logo never blocks a view, and the institution **name** always
stays textual next to the icon (colour is never the only identifier).
All `abi` fields stay `null`: no IBAN/alias deducing. **Rejected.**
Per-page `<img>` tags with hard-coded paths (N copies of the
lookup), CDN/remote SVGs (offline-first rule), and a mergers table
guessing historic↔current identities (the containment rule already
covers the real labels without inventing corporate history).

## D13 — Entity pictograms are a separate channel from ligatures and logos (Task 016)

**Context.** The reference package ships 136 entity pictograms in 8
groups. The app already renders two icon kinds: Material Symbols
**font ligatures** (everywhere — nav, actions, empty states) and
institution **logos** (Task 015). Pages also carry inconsistent
ad-hoc glyphs (the ✓/✗ text chips on the dashboard, the kind-group
ligatures). Three libraries rendering the same functions would be
worse than any of them. **Decision.** `xm-icon` +
`EntityIconsService` own the *semantic* icons: qualified ids
(`account:bank-account`), never file paths in components; the
semantic mapping from the domain enums lives in a typed TS module
(`core/entity-icon-mapping.ts`), presentation-only — SQLite and the
REST API never see an icon. Colouring reuses the Task 015 mask
machinery: `theme` (currentColor, themes for free) / `semantic`
(catalogue suggestion) / `custom`; sizes are the standard scale
16/20/24/32/48 as design tokens. The split rule: **ligatures stay
for UI actions** (add/edit/chevrons/pagination/empty states/brand
mark), **logos identify institutions**, **pictograms identify
entity kinds** — the gallery shows the combinations (Fineco +
bank-account, Postepay + prepaid-card, cash without institution).
Unknown enum values and unknown ids degrade to
`navigation:generic`; gaps are documented, not filled by invention
(the `other` kind reuses the generic glyph; `cleared` and
`reconciled` share one check circle, disambiguated by the text
label and the tone). **Rejected.** Swapping the whole app to the
new library (the ligature channel is fine for actions and the
bundle already ships the font), per-colour/per-size SVG copies (the
mask tints and scales), and storing icon paths in the DB (icons are
presentation, not data).
