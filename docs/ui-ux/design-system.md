# Design system

Task 005 · Angular 21 + Angular Material 21 + Angular CDK · single
source of truth: [`frontend/src/styles/_tokens.scss`](../../frontend/src/styles/_tokens.scss).

## Principles

1. **Tokens, not literals.** Components never hard-code a colour, a
   radius or a duration: everything resolves to a `--xmoney-*` CSS
   custom property emitted from the SCSS token maps. Changing the
   identity means editing one file.
2. **Material as the engine, XMoney as the skin.** Angular Material
   provides components, accessibility and motion; its system tokens
   (`--mat-sys-*`) are overridden with the same brand values so
   Material surfaces and XMoney chrome stay coherent in both themes.
3. **Neon accents, discrete.** The brand neons (teal `#2DD4BF`, violet
   `#A78BFA`, emerald `#34D399`, rose `#FB7185`, amber `#FBBF24`) are
   the *dark-theme* references. On the light theme the same hues are
   replaced by AA-contrast tonal variants (teal-700 `#0F766E`,
   violet-700 `#6D28D9`, …) so text and fills stay readable on white.
   The neon glow (`--xmoney-glow`) is reserved for active nav items and
   key figures — never spread over whole surfaces.
4. **No financial logic in the design system.** The generic components
   format and colour what they are given; deciding *which* number is
   positive belongs to the pages (Tasks 006+).

## Colour tokens

Emitted by the `xm-color-tokens($mode)` mixin from `:root` (light) and
`html.dark-theme` (dark):

| Token | Light | Dark | Role |
|---|---|---|---|
| `--xmoney-bg` | `#F5F7FA` | `#0B1120` | page background |
| `--xmoney-surface` | `#FFFFFF` | `#182235` | cards, sidebar, top bar |
| `--xmoney-surface-2` | `#F8FAFC` | `#1E293B` | elevated / inset surfaces |
| `--xmoney-border` / `-border-strong` | `#E2E8F0` / `#CBD5E1` | `#293548` / `#3B4A61` | hairlines, dividers |
| `--xmoney-text` / `-text-muted` | `#0F172A` / `#475569` | `#E2E8F0` / `#94A3B8` | body / secondary text |
| `--xmoney-primary` | `#0F766E` | `#2DD4BF` | brand accent, active states |
| `--xmoney-secondary` | `#6D28D9` | `#A78BFA` | secondary accent |
| `--xmoney-positive` / `-negative` / `-warning` | `#047857` / `#BE123C` / `#B45309` | `#34D399` / `#FB7185` / `#FBBF24` | deltas, badges, states |

Legacy aliases (`--xmoney-accent/ok/warn`) keep the pre-Task-005 pages
working; they resolve to the semantic tokens.

## Tone system

`xm-badge`, `xm-amount` and `xm-delta` share one vocabulary: **tones**
(`neutral · positive · negative · info · warning`). The tone → colour
mapping lives once, in the `$tone-tokens` SCSS map, and is mirrored in
TypeScript by [`frontend/src/app/ui/tone.ts`](../../frontend/src/app/ui/tone.ts)
(`XmTone`, `TONE_TOKENS`, `toneFromSign()` — a sign-to-tone helper with
no knowledge of *which* figure it colours). Components accept
`tone` or `tone="auto"` (derive from the sign).

## Typography & type scale

- **UI face: Roboto**, self-hosted (`frontend/public/fonts/roboto-latin.woff2`,
  variable 400–700, latin subset) with `font-display: swap` and a
  `preload` in `index.html`. Material's typography tokens name `Roboto`
  with **no fallback**; without a hosted face every Material surface
  silently falls back to serif (hit once, fixed once).
- **Icons: Material Symbols** (variable, self-hosted the same way).
- Material owns component typography via `mat.theme()`; the token scale
  (`--xmoney-text-{xs…3xl}-size/-line`, `--xmoney-weight-*`) serves
  plain markup: page headers, galleries, tables.
- The UI is bilingual (it/en) through typed dictionaries
  (`core/i18n.ts`, `TranslationKey = keyof typeof it`); every string a
  component renders comes from a key present in both dictionaries.

## Spacing, radii, elevation, motion, z-index

Mode-independent tokens (`xm-static-tokens` mixin, emitted once on
`:root`):

- `--xmoney-space-1…8` — 0.25 → 4 rem (4 px step family);
- `--xmoney-radius-sm…full` — 6 / 10 / 14 / 20 px / 999 px;
- `--xmoney-elevation-1…3` per theme (light shadows are ink-tinted,
  dark shadows are black-tinted — one set cannot serve both);
- `--xmoney-motion-fast/normal/slow` (120/200/320 ms) +
  `--xmoney-motion-easing` (M3 emphasized-decelerate);
- `--xmoney-z-sidebar/topbar/overlay/menu/dialog/snackbar` (20…70);
- `--xmoney-sidebar-width` (264 px) and
  `--xmoney-sidebar-collapsed-width` (72 px);
- `--xmoney-breakpoint-sm/md/lg` (600/960/1280 px) — canonical values;
  CSS media queries cannot read custom properties, so the shell
  mirrors them in TypeScript (documented in layout.md).

## Generic UI components (`frontend/src/app/ui/`)

Financial-logic-free building blocks, each covered by vitest
(`ui.spec.ts`) and showcased in the UI Gallery:

| Component | Inputs / outputs | Notes |
|---|---|---|
| `xm-badge` | `label` (required), `icon`, `iconId`, `tone` | pill status chip; `data-tone` attribute for tests; `iconId` renders an entity pictogram, `icon` a ligature |
| `xm-amount` | `value: number \| null`, `currency`, `tone` | `Intl.NumberFormat` currency format in the **active locale**; `null` renders an em dash (never a fake zero); tabular figures |
| `xm-delta` | `value` (required), `unit: 'percent' \| 'absolute'`, `tone` | arrow + signed value; percent via `style:'unit'`, absolute with forced sign |
| `xm-empty-state` | `icon`, `title`, `message`, action slot | renders emptiness honestly (no-invented-data rule) |
| `xm-loading` | `label` | `MatProgressSpinner` + `role="status"` |
| `xm-error-state` | `title`, `message`, `retry` output | `role="alert"` + retry button |
| `xm-institution-icon` | `institution`, `mode`, `size`, `color`, `tooltip`, `decorative` | financial-institution logo from the local catalogue (Task 015) — see below |
| `xm-icon` | `icon`, `size`, `colorMode`, `color`, `label`, `decorative`, `tooltip`, `chip` | entity **pictogram** from the entity catalogue (Task 016) — see below |

Rule for Tasks 006+: a page shows a number with `xm-amount`, a change
with `xm-delta`, a status with `xm-badge`, an institution with
`xm-institution-icon` — and nothing re-implements formatting, tone
logic or institution lookups.

## Financial institution icons (Task 015)

`frontend/src/app/ui/financial-institution-icon.component.ts` renders
a bank/broker logo in three modes, backed by
`FinancialInstitutionsService` (`core/`) over
`core/bank-registry.json` — the frontend copy of
`docs/reference/xmoney-bank-icons/registry.json`; the SVG assets live
in `frontend/public/banks/{original,monochrome,compact}/` (local
files, no CDN).

| Mode | Rendering | Use |
|---|---|---|
| `original` | `<img>` of the coloured logo, **never recoloured** | detail views, gallery |
| `monochrome` | black adaptation used as a **CSS mask** (`--inst-mask`), tinted with `background-color` | themed surfaces, brand-colour accents |
| `compact` (default) | generic monogram, same mask machinery | dense lists (wordmarks are illegible small) |

Colour precedence: the `color` input → the catalogue's
`suggestedColor` → `var(--xmoney-text)` (theme-correct by default).
The chip carries a **white** background (`--xmoney-glyph-chip`, the
mode-independent token added 2026-12-26: «applica sfondo bianco ai
glifi») + a token border, so the mask stays legible on both themes
and a row's logo chip and pictogram chip match.

Resolution rules (service): a raw label (the account's `institution`
field) matches by id, then normalised equality on name/aliases
(accents, case, legal-form noise stripped), then **unambiguous**
whole-word containment either direction — «BANCA GENERALI 20» finds
Banca Generali, a bare «Banca» finds nothing (ambiguous). Unknown
labels, cash accounts and `null` always degrade to
`banks/compact/generic-bank.svg`; the failure is never an error. All
`abi` fields are `null` by design (unverified — never deduced).

Accessibility: `role="img"` + `aria-label` (the resolved institution
name) unless `decorative="true"` — set it when the name is already
rendered next to the icon (accounts rows, filter options), so the
icon stays hidden from assistive tech.

**Adding an institution**: extend the reference package (SVGs +
`registry.json` + `SOURCES.md`), then re-copy the three variant
folders and the registry into the frontend. No code changes.

## Entity pictograms (`xm-icon`, Task 016)

The conceptual split with the institution icons: a **logo**
(`xm-institution-icon`) identifies the *institution*; a **pictogram**
(`xm-icon`) identifies the *kind of entity* — an account kind, a
payment instrument, an investment, a transaction type, a category, a
status, a navigation section. The two share the same rendering
machinery (a CSS mask tinted with `background-color`), so sizing and
colouring behave identically across the app.

Assets and catalogue: the `docs/reference/xmoney-entity-icons/`
package (136 icons, 8 groups) copied into
`frontend/public/entity-icons/` (SVGs + `registry.json` +
`SOURCES.md` + the Apache-2.0 licence text — local files, no CDN).
`EntityIconsService` (`core/entity-icons.service.ts`) reads the
frozen frontend copy `core/entity-registry.json`; every entry is
addressed by a **qualified id** (`account:bank-account`,
`transaction:transfer`, `navigation:generic`, …) — components never
see file paths, and the DB/API never see icons at all (presentation
only).

Component (`ui/xmoney-icon.component.ts`):

- `icon` — the qualified id; unknown, empty and `null` ids all
  degrade to the fallback `navigation:generic` (resolution never
  fails);
- `size` — `16 | 20 | 24 | 32 | 48`, the standard scale, emitted as
  design tokens `--xmoney-icon-{xs,sm,md,lg,xl}` (`styles/_tokens.
  scss`) and as a `data-size` attribute for tests;
- `colorMode` — `theme` (default) tints with `currentColor` so the
  icon follows the surrounding text (light/dark/system themes and
  any coloured container work for free); `semantic` uses the
  catalogue's `suggestedColor`; `custom` uses the `color` input
  (falling back to the suggestion, then to the theme colour);
- `label` / `decorative` / `tooltip` — accessibility as with the
  institution icon: `role="img"` + the catalogue's Italian label by
  default; set `decorative="true"` when a visible label already
  describes the icon;
- `chip` — `true` puts the glyph on a **white chip** (the same
  `--xmoney-glyph-chip` token + border + radius as the institution
  chip; user decision 2026-12-26: the bare line-art glyphs washed
  out on the page surface). The class lands on the `<xm-icon>`
  **host** (`xm-icon.xm-icon--chip`), not on the inner `.xm-icon`
  span — selectors must use the tag, not the class, to find it.

**Semantic mapping** (`core/entity-icon-mapping.ts`): the typed,
testable bridge from the domain enums to catalogue ids —
`accountKindIconId`, `transactionStatusIconId`, `healthCheckIconId`.
It lives in TypeScript (never in SQLite or the REST API), returns
`navigation:generic` for unknown values, and documents its gaps:
the `other` account kind has no dedicated pictogram, and
`cleared`/`reconciled` share one check-circle pictogram (the text
label and the tone disambiguate).

**The ligature/pictogram split rule**: `xm-icon` renders *semantic*
icons (entities, sections). Material Symbols **font ligatures** stay
for pure UI actions (add/edit/chevrons/pagination), empty-state and
placeholder icons, and the shell brand mark — two libraries, two
distinct jobs, nothing rendered twice.

**Adding an icon**: extend the reference package (SVG + a
`registry.json` entry with label, aliases, suggested colour), copy
the assets and re-copy the registry into `core/`. **Mapping a new
entity type**: add a case to `core/entity-icon-mapping.ts` (plus a
mapping spec row) — no component or template changes.

## Theming

`SettingsService.themeMode()` is `light | dark | system`; `system`
follows `prefers-color-scheme` live (a `matchMedia` listener flips the
root class without a reload). The stored mode (`xmoney.theme`) is
applied **before first paint** by a bootstrap script in `index.html`,
so a dark-mode user never sees a light flash. `darkTheme` is a
`computed` signal; the effect that toggles `html.dark-theme` also
persists the choice. Three entry points: the top-bar theme cycle
button (light → dark → system), the settings menu, and the radio group
in **Impostazioni**.

## UI Gallery

`/ui-gallery` (`pages/gallery/`) renders every token, tone, component,
state and provision (dialog, snackbar) on one page, plus the
**institution icons** section (Task 015) and the **entity
pictograms** section (Task 016): both catalogues in a grid with live
group / search / colour-mode / size controls and the logo+pictogram
combination examples. The *sidebar link* is dev-only (`isDevMode()`
filter in `app.ts`); the route always exists so e2e and bookmarks
reach it in production builds.