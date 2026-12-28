# Task 015 — Financial Institution Icons — final report

**Scope.** Integrate the `docs/reference/xmoney-bank-icons/` package
(23 institutions + brands, 72 SVGs in three variants, registry,
catalog, provenance docs) into the frontend as a **reusable UI-kit
component** and a **centralised catalogue service** — no financial
logic, no SQLite schema changes. The icons appear where an institution
is already shown (accounts page, register account filter) and in a new
**UI Gallery** section that exercises every mode, colour and size.

Related: [design-system.md](../ui-ux/design-system.md),
[D12](../ui-ux/design-decisions.md),
[reference package](../reference/xmoney-bank-icons/README.md),
[ROADMAP](../ROADMAP.md).

## 1. Activities performed

1. **Assets** — the package's `original/` (24), `monochrome/` (24) and
   `compact/` (24, incl. the generic bank pictogram) copied to
   `frontend/public/banks/` together with `SOURCES.md` and
   `FONT-LICENSE.txt` (provenance stays in the tree). The reference
   package itself (`docs/reference/xmoney-bank-icons/`) is committed
   unchanged; the frontend copy is additive.
2. **Catalogue** — `frontend/src/app/core/bank-registry.json`, the
   frontend copy of the package's `registry.json`, statically imported
   (`resolveJsonModule: true` in `tsconfig.json`). One deliberate
   extension: `poste-italiane` gained the aliases `Posta Clik` /
   `PostaClick` (the source DB stores POSTA CLIK accounts under that
   name; verified against `data/money.sqlite`). All `abi` fields stay
   `null` — unverified by design.
3. **Service** — `FinancialInstitutionsService` (`providedIn: 'root'`,
   `core/financial-institutions.service.ts`): label normalisation
   (accents, case, whitespace, legal-form noise), lookup by id →
   normalised equality on name/aliases → **unambiguous** whole-word
   containment either direction; `iconUrl(inst, mode)` with the generic
   pictogram as the universal fallback; `suggestedColor()`.
4. **Component** — `<xm-institution-icon>`
   (`ui/financial-institution-icon.component.ts`): signal inputs
   `institution` (raw label, `string | null`), `mode`
   (`original | monochrome | compact`, default `compact`), `size`,
   `color`, `tooltip`, `decorative`. `original` renders an `<img>`
   (never recoloured); the other two render a chip whose inner span is
   a **CSS mask** tinted by `background-color` (custom colour →
   catalogue suggestion → `var(--xmoney-text)`), so both themes stay
   legible. Accessibility: `role="img"` + `aria-label` unless
   `decorative` (the name is rendered next to the icon), otherwise
   `aria-hidden`.
5. **Integration** — accounts page: the institution sub-line of each
   account row now carries a 14 px decorative icon; register
   (`/transactions`): the account-filter options carry a 16 px
   decorative icon. Both pages keep the institution **name** textual —
   colour is never the only identifier.
6. **UI Gallery** — new `gallery-section-banks`: mode radio group
   (`original`/`monochrome`/`compact`), size slider (16–96 px),
   suggested-vs-custom colour toggle + colour input, and a grid with
   **all 23 institutions + one fallback cell** («Banca Fantozzi e
   Figli», unknown label). 12 new i18n keys × it/en.
7. **Tests** — `financial-institutions.service.spec.ts` (8 tests:
   catalogue integrity, normalisation, byId, lookup exact/alias/
   compound/ambiguous/none, iconUrl per mode + fallback, suggested
   colour) and `financial-institution-icon.component.spec.ts` (9
   tests: default compact mask, original img, suggested/custom colour,
   unknown → generic, null → generic + text token, decorative
   a11y, resolved aria-label, size + tooltip). One new e2e test for
   the gallery section; the accounts grouping e2e test now asserts the
   icon renders and is decorative.
8. **Docs** — design-system section, D12, ROADMAP row, screenshots
   (`gallery-banks.png` + recaptured gallery/accounts/transactions).

## 2. Design decisions

See [D12](../ui-ux/design-decisions.md) (local catalogue only, no
inferred associations, generic fallback) and the component notes in
[design-system.md](../ui-ux/design-system.md).

## 3. Tests executed and results

| Suite | Result |
|---|---|
| vitest (`npx ng test`, Docker) | **121 passed / 11 files** (was 100 before Task 015: +8 service, +9 component, +1 accounts-page icon assertion absorbed in existing specs) |
| e2e (Playwright, Docker) | **27 passed** (was 26: +1 gallery-section test; the accounts test extended) |
| Angular build | clean (frontend image rebuilt; budgets unchanged) |

## 4. Acceptance verification (spec §10)

- **Build** — frontend image rebuilt from scratch, served by nginx.
- **Unit tests** — component (9) + service (8) + fallback (both
  specs: unknown label → `banks/compact/generic-bank.svg`).
- **Themes** — gallery cells render on the light and dark captures;
  the mask tint falls back to `var(--xmoney-text)` when no colour is
  chosen, so contrast is theme-correct by construction.
- **Dynamic colouring** — gallery colour input drives
  `[style.background-color]` live (e2e asserts the mask URL; vitest
  asserts the tint precedence custom → suggested → token).
- **Responsive** — the gallery grid is `auto-fill minmax(150px, 1fr)`;
  the icons themselves are size-driven, no layout dependence.
- **Screenshot** — `docs/ui-ux/screenshots/gallery-banks.png`
  (section element) plus recaptured `gallery-light/dark.png`.
- **Documentation** — design-system.md section + D12 + ROADMAP.

## 5. Residual issues & known quirks

- **ABI stays `null`** everywhere: the package deliberately carries no
  verified ABI, and the service never deduces one (no-invented-data).
- **Historic ↔ current labels**: matching is by *unambiguous
  containment*, never by a mergers table — «BANCO POSTA 11» resolves
  because it contains exactly one candidate, «Banca» alone resolves to
  nothing (ambiguous) → fallback. This is the spec's
  "no ambiguous associations" rule enforced in code.
- **Register transfer counterpart**: the transfer tooltip carries only
  the counterpart *account name* (no institution column in that
  payload), so the counterpart chip shows the generic pictogram until
  a future task adds the institution to the transfer projection.
- **Wordmarks at small sizes**: horizontal wordmarks (e.g. Trade
  Republic) are illegible under ~24 px — hence `compact` as the
  default mode in dense lists.
- **Two registry copies** (reference package + frontend) by design:
  the package keeps its provenance untouched; extend the package and
  re-copy, or extend the frontend copy and note it (the PosteClik
  aliases are such a note).

## 6. Future usage (Tasks 008+)

- Any screen showing an institution uses the component — never a bare
  `<img>` or a duplicated lookup:

  ```html
  <xm-institution-icon
    [institution]="account.institution"
    [mode]="'monochrome'"
    [size]="20"
    [tooltip]="account.institution"
  />
  ```

  Omit `decorative` when the name is **not** rendered next to the
  icon (then the component supplies `aria-label`).
- **Dashboard (009)**, **Investments (012)** and **Reports (009)**
  placeholders: same pattern; brokerage/securities entries
  (Trade Republic etc.) already exist in the catalogue.
- **Adding an institution**: edit `docs/reference/xmoney-bank-icons/`
  (SVGs + `registry.json` + `SOURCES.md`), re-copy the three variant
  folders to `frontend/public/banks/` and the registry to
  `core/bank-registry.json`. No code changes — the service and the
  component pick the entry up automatically.
- **Aliases** are search hints, not merger facts: add the label as
  stored in `data/money.sqlite` (see the PosteClik precedent).

## 7. How to verify

```bash
# Rust workspace (untouched by this task, kept for completeness)
docker run --rm -v "$PWD:/src" -v xmone-cargo-cache:/cargo -w /src/backend \
  -e CARGO_HOME=/cargo rust:1-bookworm cargo test

# Angular unit tests
docker run --rm -v "$PWD/frontend:/w" -w /w node:22-bookworm-slim sh -c "npx ng test"

# e2e (rebuild both images: the e2e image COPYs tests/e2e/,
# the stack serves the frontend image)
docker compose up -d --build xmoney-frontend
docker compose --profile e2e build xmoney-e2e
docker compose --profile e2e run --rm xmoney-e2e

# Recapture the documentation screenshots (gallery-banks.png added)
docker compose --profile e2e run --rm \
  -v "$PWD/docs/ui-ux/screenshots:/out" xmoney-e2e node capture.mjs
```