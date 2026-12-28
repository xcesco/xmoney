# Task 016 — Financial Entity Icons

Report of the integration of the `docs/reference/xmoney-entity-icons/`
package (136 pictograms, 8 groups) into the UI. Design decision:
[D13](../ui-ux/design-decisions.md); usage guide:
[design-system.md](../ui-ux/design-system.md) §«Entity pictograms».

## 1. What was built

### Assets (local, no CDN)

- `frontend/public/entity-icons/` — the package's 136 SVGs,
  `registry.json`, `SOURCES.md` and the Apache-2.0 licence text
  (119 Material Symbols Outlined icons + 3 original payment
  pictograms; provenance kept).
- `frontend/src/app/core/entity-registry.json` — the frozen frontend
  copy of the registry (the reference package stays the provenance
  copy, same two-copy pattern as the bank icons).

### Service — `core/entity-icons.service.ts`

`EntityIconsService` (root-injectable): every entry addressed by a
**qualified id** (`account:bank-account`, `transaction:transfer`,
`navigation:generic`, …). `resolve()` never fails — unknown, empty
and `null` ids answer with the fallback `navigation:generic` — so
components render unconditionally and never see file paths. Plus
`byId`, `assetUrl`, `suggestedColor`, `label` and a case/space-
insensitive `search` over id/key/label/aliases (the gallery).

### Component — `ui/xmoney-icon.component.ts` (`xm-icon`)

Signal inputs `icon`, `size`, `colorMode`, `color`, `label`,
`decorative`, `tooltip`. Rendering reuses the Task 015 machinery: a
CSS mask (`--xm-icon-mask` built in a TS computed) tinted with
`background-color`.

- **Colour modes**: `theme` → `currentColor` (inherits the
  surrounding text colour — light/dark/system themes and coloured
  containers work for free); `semantic` → the catalogue's
  `suggestedColor`; `custom` → the `color` input (suggestion →
  currentColor as fallbacks). No per-colour or per-size SVG copies.
- **Sizes**: `16 | 20 | 24 | 32 | 48`, the standard scale, emitted
  as design tokens `--xmoney-icon-{xs,sm,md,lg,xl}`
  (`styles/_tokens.scss`, unitless map + `px` in the mixin) and as a
  `data-size` attribute (token-driven CSS, testable).
- **Accessibility**: `role="img"` + `aria-label` (the label input or
  the catalogue's Italian label) unless `decorative="true"`;
  optional tooltip.

### Semantic mapping — `core/entity-icon-mapping.ts`

Typed, presentation-only bridge from the domain enums (never in
SQLite, never in the REST API, no SVG path stored anywhere):

| Domain value | Catalogue id |
|---|---|
| `AccountKind.bank` | `account:bank-account` |
| `AccountKind.cash` | `account:cash-account` |
| `AccountKind.credit` | `account:credit-card-account` |
| `AccountKind.investment` | `account:investment-account` |
| `AccountKind.other` | `navigation:generic` — **documented gap** (no generic-account pictogram; the old ligature was `category`) |
| `TransactionStatus.uncleared` | `status:pending` |
| `TransactionStatus.cleared` | `status:reconciled` — **shared** (one check-circle pictogram; the text label + tone disambiguate) |
| `TransactionStatus.reconciled` | `status:reconciled` |
| health check ok / ko | `status:reconciled` / `status:error` |

Unknown/null values degrade to `navigation:generic`. Extending the
mapping = one case + one spec row.

### Badge extension

`xm-badge` gained an `iconId` channel rendering `<xm-icon>` at 16 px
next to the label; the existing ligature `icon` channel is
unchanged. A badge never carries both.

## 2. Where it was wired in

| Surface | Change |
|---|---|
| Shell sidebar (`core/nav-items.ts`, `app.html`) | nav icons are now entity ids (`navigation:dashboard` … `navigation:settings`); the `.nav-icon` class stays so the existing e2e assertion holds. Explorer & UI-gallery nav → `navigation:generic` (**documented gap**: no database/palette pictogram). |
| Accounts page | kind-group headers render the kind pictogram (`accountKindIconId`), primary-tinted via currentColor; `KIND_ICONS` ligature map deleted. |
| Account dialog | kind `<mat-option>`s carry the kind pictogram. |
| Register | status filter options and row-menu status items carry `transactionStatusIconId`; the transfer badge uses `iconId="transaction:transfer"` (ligature gone); category/payee filter selects get an `entity:category` / `entity:payee` `matPrefix` pictogram. |
| Dashboard (overview) | the ✓/✗ text glyphs in the health-check chips become `healthCheckIconId` pictograms (theme mode inherits the chip's ok/warn colour). |
| UI Gallery | new «Pittogrammi delle entità» section: full catalogue (136 cells with label + technical id), group filter (native select), search (id/key/label/alias), colour-mode radios (theme/semantic/custom) + colour picker, size select (16–48), and the logo+pictogram combination examples (Fineco + bank-account, Postepay + prepaid-card, UniCredit + investment-account, cash without institution). |

Screens without a pertinent surface (schedule, budget, reports,
settings — placeholder pages) were left untouched: no superfluous
decorative icons, no new financial features. Material Symbols
**ligatures** remain for UI actions, empty states and the brand
mark (the split rule of D13).

## 3. Tests

- **vitest — 142/142** (14 files; was 121): +21 new tests —
  `entity-icons.service.spec.ts` (7: 136 unique qualified ids, 8
  groups summing to 136, resolve-never-fails, assetUrl, colours,
  search incl. `account:` → 13), `entity-icon-mapping.spec.ts` (4:
  every enum value maps to an existing catalogue id, unknown degrades,
  health checks), `xmoney-icon.component.spec.ts` (10: themed mask +
  data-size, semantic/custom tinting and fallbacks, aria roles,
  decorative, label override, tooltip).
- **e2e — 28/28**: new gallery test (136 cells with labels and
  technical ids, group filter → 12 payment cells, search «DIVIDENDO»
  → 1 cell, semantic mode → `rgb(52, 211, 153)`, size select →
  `data-size="48"`, 4 combination cells).
- **build**: frontend production build green (also caught the
  template-type errors below).

## 4. Screenshots

`docs/ui-ux/screenshots/gallery-entities.png` (section) and the
recaptured full-page `gallery-light.png` / `gallery-dark.png` (the
gallery grew to ~5.6 k px; the capture viewport is 6400 px).

## 5. Missing icons & criticities

- **Gaps documented, not invented**: the `other` account kind and
  the explorer/UI-gallery nav entries use `navigation:generic`;
  `cleared`/`reconciled` share one pictogram.
- **`HTMLSelectElement.valueAsNumber` is missing** in the e2e
  image's Chromium: the gallery size select parses `value` through a
  typed component method instead (the controlled `[value]` binding
  turned a nullish signal into an empty select — the e2e caught it).
- **happy-dom lowercases colour keywords** (`currentColor` →
  `currentcolor`): the component spec compares case-insensitively
  (hex colours stay verbatim, as in Task 015).
- **Template backticks**: an HTML comment inside a component's
  inline template literal ended the template early (the badge) —
  comments with backticks belong outside the template.
- The registry's `labelIt` is Italian-only (the package is it-IT):
  the gallery group labels come from the registry, while the
  control labels are i18n keys.
## 6. Follow-up — per-account pictogram and colour

User request after Task 016: every account can carry its own
pictogram and colour, and the icons grow ("un po' più grandi").

### Data model (migration `0004_account_icons`)

- `accounts.icon_id TEXT` — the account's icon id: a bank-registry id
  (the picker's vocabulary) or an entity-catalogue id; `NULL` = the
  kind's pictogram. `accounts.icon_color TEXT` — hex colour; `NULL` =
  the catalogue's suggested colour.
- The backend stores both strings **verbatim**: the catalogue is a
  frontend concern, the API only round-trips them (`AccountInput` /
  `OwnedAccount` gained the two fields; `#[serde(default)]` keeps
  pre-feature clients working). The ETL's accounts upsert lists its
  columns explicitly, so re-runs never touch the new columns — the
  same policy as `status` (ADR-018).

### UI

- **Accounts page**: the row's first cell renders a **32 px** icon —
  `<xm-institution-icon>` for bank ids, `<xm-icon>` for the kind
  default and for legacy entity ids; the colour is the stored one or
  the catalogue's suggestion; the kind-group headers were raised
  24 → 32 px for coherence.
- **Account dialog**: an icon picker and a colour row — «colore
  suggerito» checkbox (`null`) or a native colour input with a live
  32 px preview.
- **User feedback round**: the first picker listed the whole entity
  catalogue (136 pictograms in 8 groups); the user wanted **the
  banks** ("non generiche tutti"). The picker now offers the 23
  institution logos (monochrome `<xm-institution-icon>` previews)
  plus the null «Predefinito (dal tipo di conto)» entry. `icon_id`
  stores a bank-registry id; rows fall back to `<xm-icon>` for the
  kind default **and** for entity ids stored before the round — no
  migration, the column is verbatim TEXT either way.

### Tests

cargo 83 · vitest 145 · e2e 29 — the api/persistence tests pin the
icon round-trip and the "update clears the icons" rule; the e2e
drives the whole dialog flow (picking **FinecoBank**) and asserts the
persisted row's computed background (`rgb(18, 52, 86)` for `#123456`).
The vitest row test covers all three render paths: bank logo, kind
default (semantic `#2DD4BF`) and legacy entity id.

### Traps hit

- The e2e volume keeps every run's accounts: name-filtered row
  lookups must take `.last()` (or the icon condition) or an older
  same-named row wins.
- `type="color"` inputs normalise their `value` to lower case in
  happy-dom (`#009EDC` → `#009edc`); assert case-insensitively.
- A closed `mat-select` renders its panel lazily: assert the options
  through the component instance, the option click through the
  opened overlay.
- The backend image must be **rebuilt** (`docker compose build
  xmoney-backend`) — a restart alone serves the stale binary and
  the new columns silently disappear from the JSON.

### Follow-up 2 — the white glyph chip (user feedback)

«Applica sfondo bianco ai glifi. Così non si vedono»: the bare
line-art pictograms floated on the page/card surface and washed out
(§3's `#2DD4BF` semantic teal on white is ~1.9:1). Fix, in the UI kit
so every future page inherits it:

- **Token**: `--xmoney-glyph-chip` (`#ffffff`, mode-independent —
  `styles/_tokens.scss`, emitted by `xm-static-tokens`). White in
  *both* themes on purpose: the chip is a badge surface, and a white
  badge keeps the neon dark-theme tints legible too.
- **`xm-icon`**: new `chip` input (default `false`); `true` adds the
  `xm-icon--chip` class on the **host** (`host: {'[class.xm-icon--chip]': 'chip()'}`)
  and the component stylesheet gives the host the chip recipe —
  white background, `--xmoney-border`, `--xmoney-radius-sm`, 3 px
  padding. Enabled on the accounts rows, the kind-group headers and
  the dialog's live preview.
- **`xm-institution-icon`**: `.inst-chip` / `.inst-logo` backgrounds
  switched from `--xmoney-surface` to `--xmoney-glyph-chip`, so a
  row's logo chip and pictogram chip are the same badge in both
  themes (Task 015's chip existed for legibility; white serves it
  better and answers the user literally).

Tests: the vitest row test pins the chip class on the row pictogram
and the kind header (plus the bank `.inst-chip`); the e2e pins the
computed `rgb(255, 255, 255)` on all three chips in the browser.
Suites: cargo 83 · vitest 145 · e2e 29 — green; screenshots
recaptured.

Trap: the chip class lands on the `<xm-icon>` **host**, while `.xm-icon`
is the inner span — `.xm-icon.xm-icon--chip` matches nothing; the
selectors must be `xm-icon.xm-icon--chip` (tag + class).

### Follow-up 3 — 24 px icons, subtotal-first blocks, chip follow

«Rendi le icone un po' più piccole, tipo 24. Negli header metti prima i
sub totale e poi la riga degli header» + «Nella dialogo cambi l'icona
più grande ma non quella in piccolo che segue (vedi prima riga)»:

- Row icons (both paths), the kind-group header icon and the dialog
  preview: 32 → **24 px** (with the white chip, 32 px read chunky on
  the phone).
- Per-currency block order: the single `thead` is **gone** — each
  `<tbody>` now opens with the **subtotal row**, then a `tr.head-row`
  carrying the column headers (the old `thead th` rules renamed to
  `.head-row th`), then the accounts. A multi-currency kind repeats
  its own header per block, so every block stays self-describing.
- The 14 px institution logo chip next to the name **follows the row
  icon**: with `icon_id` set the big chip already carries the
  identity, so the small one is dropped (the institution name text
  stays). A browser probe pinned the mismatch the user saw on the
  first row: after saving, the row's big icon became the picked logo
  while the small chip still showed the old bank logo.

Tests: the vitest group test pins the block order (subtotal first,
`tr.head-row` after); the row-icon test pins the 24 px tokens, the
chip class and the chip-follow rule; the e2e pins the 24 px header
icon. Suites: cargo 83 · vitest 145 · e2e 29 — green; screenshots
recaptured.
