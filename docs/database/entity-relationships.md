# Entity relationships

The Microsoft Money schema declares **no foreign keys**: referential integrity is implicit in *handle* columns (`h<Table>` naming). The persistence layer (`xmoney-persistence::introspection`) infers relationships from the schema with two rules:

1. **Handle convention** — a column `hXxx`/`lHxxx` points at the table named by the remainder of the name (`TRN.hacct` → `ACCT.hacct`). Camel-case handles carry extra meaning (`htrnFrom` → the outgoing leg of a transfer; `hcatInterest` → the interest category of an account).
2. **Verification** — a relationship is **verified** when the target column is the target table's primary key, or when an index covers the source or target column; a self-referencing handle whose target column is not a key (e.g. `ACCT.hacctRel`, `LOT.hlotLink`) stays **hypothesized**.

The inference reports **79 relationships** across 36 source tables: **74 verified**, **5 hypothesized** (all self-references). The same data is served live by `GET /api/v1/database/relationships`.

## Core entity graph

```mermaid
erDiagram
    ACCT ||--o{ ACCT : "hacctRel (hypothesized)"
    ADDR ||--o{ ACCT : "haddr"
    CAT ||--o{ ACCT : "hcatEmpMatch"
    CAT ||--o{ ACCT : "hcatEmpMatchPost"
    CAT ||--o{ ACCT : "hcatEndAdj"
    CAT ||--o{ ACCT : "hcatInterest"
    CAT ||--o{ ACCT : "hcatOpenAdj"
    CAT ||--o{ ACCT : "hcatPrincipal"
    CAT ||--o{ ACCT : "hcatService"
    CRNC ||--o{ ACCT : "hcrnc"
    FI ||--o{ ACCT : "hfi"
    BGT ||--o{ BGT_ITM : "hbgt"
    CAT ||--o{ BGT_ITM : "hcat"
    CAT ||--o{ CAT : "hcatParent"
    CRNC ||--o{ CNTRY : "hcrncDef"
    CRNC ||--o{ CRNC_EXCHG : "hcrncFrom"
    CRNC ||--o{ CRNC_EXCHG : "hcrncTo"
    ADDR ||--o{ FI : "haddr"
    ACCT ||--o{ LOT : "hacct"
    LOT ||--o{ LOT : "hlotLink (hypothesized)"
    LOT ||--o{ LOT : "hlotOpen (hypothesized)"
    SEC ||--o{ LOT : "hsec"
    ADDR ||--o{ PAY : "haddr"
    PAY ||--o{ PAY : "hpayParent"
    CNTRY ||--o{ SEC : "hcntry"
    CRNC ||--o{ SEC : "hcrnc"
    SEC ||--o{ SEC : "hsecLink (hypothesized)"
    CAT ||--o{ SIC : "hcat"
    ACCT ||--o{ SOQ : "hacct"
    SEC ||--o{ SOQ : "hsec"
    SEC ||--o{ SP : "hsec"
    ACCT ||--o{ TRN : "hacct"
    CAT ||--o{ TRN : "hcat"
    PAY ||--o{ TRN : "hpay"
    SEC ||--o{ TRN : "hsec"
    TRN ||--o{ TRN : "htrnSrc (hypothesized)"
    CRNC ||--o{ TRN : "lHcrncUser"
    TRN ||--o{ TRN_INV : "htrn"
    TRN ||--o{ TRN_XFER : "htrnFrom"
    TRN ||--o{ TRN_XFER : "htrnLink"
    ACCT ||--o{ XACCT : "hacct"
    TRN ||--o{ XACCT : "htrnIdLast"
    PAY ||--o{ XPAY : "hpay"
```

> Cardinalities follow the handle semantics (one account has many transactions; a category groups many transactions). They are inferred, not declared — the source schema has no foreign keys.

## Full list

| Source | Target | Kind | Note |
|---|---|---|---|
| `ACCT.hacctRel` | `ACCT.hacctRel` | hypothesized | self-reference (hierarchy) |
| `ACCT.haddr` | `ADDR.haddr` | verified |  |
| `ACCT.hcatEmpMatch` | `CAT.hcat` | verified | employee match category |
| `ACCT.hcatEmpMatchPost` | `CAT.hcat` | verified | employee match category (post-tax) |
| `ACCT.hcatEndAdj` | `CAT.hcat` | verified | closing budget adjustment category |
| `ACCT.hcatInterest` | `CAT.hcat` | verified | interest category of the account |
| `ACCT.hcatOpenAdj` | `CAT.hcat` | verified | opening budget adjustment category |
| `ACCT.hcatPrincipal` | `CAT.hcat` | verified | principal category of the account |
| `ACCT.hcatService` | `CAT.hcat` | verified | service-fee category of the account |
| `ACCT.hcrnc` | `CRNC.hcrnc` | verified |  |
| `ACCT.hfi` | `FI.hfi` | verified |  |
| `BGT_ITM.hbgt` | `BGT.hbgt` | verified |  |
| `BGT_ITM.hcat` | `CAT.hcat` | verified |  |
| `CAT.hcatParent` | `CAT.hcatParent` | verified | self-reference (hierarchy) |
| `CAT.hct` | `CT.hct` | verified |  |
| `CLI_DAT.hcli` | `CLI.hcli` | verified |  |
| `CNTRY.hcrncDef` | `CRNC.hcrnc` | verified | default currency of the country |
| `CRIT.hitm` | `ITM.hitm` | verified |  |
| `CRIT.hview` | `VIEW.hview` | verified |  |
| `CRNC_EXCHG.hcrncFrom` | `CRNC.hcrnc` | verified | source currency of an exchange rate |
| `CRNC_EXCHG.hcrncTo` | `CRNC.hcrnc` | verified | target currency of an exchange rate |
| `FI.haddr` | `ADDR.haddr` | verified |  |
| `ITM.hcli` | `CLI.hcli` | verified |  |
| `LOT.hacct` | `ACCT.hacct` | verified |  |
| `LOT.hlotLink` | `LOT.hlotLink` | hypothesized | self-reference (hierarchy) |
| `LOT.hlotOpen` | `LOT.hlotOpen` | hypothesized | self-reference (hierarchy) |
| `LOT.hsec` | `SEC.hsec` | verified |  |
| `MAIL.hacct` | `ACCT.hacct` | verified |  |
| `MAIL.hfi` | `FI.hfi` | verified |  |
| `PAY.haddr` | `ADDR.haddr` | verified |  |
| `PAY.hpayParent` | `PAY.hpayParent` | verified | self-reference (hierarchy) |
| `PORT_REC.hacct` | `ACCT.hacct` | verified |  |
| `PORT_REC.hsec` | `SEC.hsec` | verified |  |
| `POS_STMT.hacct` | `ACCT.hacct` | verified |  |
| `PRODUCT.hcat` | `CAT.hcat` | verified |  |
| `PROV.haddr` | `ADDR.haddr` | verified |  |
| `PROV_FI.haddr` | `ADDR.haddr` | verified |  |
| `PROV_FI.hfi` | `FI.hfi` | verified |  |
| `PROV_FI.hprov` | `PROV.hprov` | verified |  |
| `PROV_FI_PAY.haddr` | `ADDR.haddr` | verified |  |
| `PROV_FI_PAY.hfi` | `FI.hfi` | verified |  |
| `PROV_FI_PAY.hpay` | `PAY.hpay` | verified |  |
| `PROV_FI_PAY.hprov` | `PROV.hprov` | verified |  |
| `SEC.hcntry` | `CNTRY.hcntry` | verified |  |
| `SEC.hcrnc` | `CRNC.hcrnc` | verified |  |
| `SEC.hsecLink` | `SEC.hsecLink` | hypothesized | self-reference (hierarchy) |
| `SIC.hcat` | `CAT.hcat` | verified |  |
| `SOQ.hacct` | `ACCT.hacct` | verified |  |
| `SOQ.hsec` | `SEC.hsec` | verified |  |
| `SP.hsec` | `SEC.hsec` | verified |  |
| `STMT.hacct` | `ACCT.hacct` | verified |  |
| `STMT.haddr` | `ADDR.haddr` | verified |  |
| `SVC.hacct` | `ACCT.hacct` | verified |  |
| `SVC.hprov` | `PROV.hprov` | verified |  |
| `TMI.hpay` | `PAY.hpay` | verified |  |
| `TMI.hproduct` | `PRODUCT.hproduct` | verified |  |
| `TRIP.hauto` | `AUTO.hauto` | verified |  |
| `TRN.hacct` | `ACCT.hacct` | verified |  |
| `TRN.hcat` | `CAT.hcat` | verified |  |
| `TRN.hpay` | `PAY.hpay` | verified |  |
| `TRN.hsec` | `SEC.hsec` | verified |  |
| `TRN.htrnSrc` | `TRN.htrnSrc` | hypothesized | self-reference (hierarchy) |
| `TRN.lHcrncUser` | `CRNC.hcrnc` | verified | original currency of a foreign-currency transaction |
| `TRN_INV.htrn` | `TRN.htrn` | verified |  |
| `TRN_INVOICE.hivty` | `IVTY.hivty` | verified |  |
| `TRN_INVOICE.hproduct` | `PRODUCT.hproduct` | verified |  |
| `TRN_INVOICE.hproj` | `PROJ.hproj` | verified |  |
| `TRN_INVOICE.htmi` | `TMI.htmi` | verified |  |
| `TRN_INVOICE.htrn` | `TRN.htrn` | verified |  |
| `TRN_OL.htrn` | `TRN.htrn` | verified |  |
| `TRN_SPLIT.htrn` | `TRN.htrn` | verified |  |
| `TRN_XFER.htrnFrom` | `TRN.htrn` | verified | source leg of an account transfer |
| `TRN_XFER.htrnLink` | `TRN.htrn` | verified | target leg of an account transfer |
| `VIEW.hcli` | `CLI.hcli` | verified |  |
| `XACCT.hacct` | `ACCT.hacct` | verified |  |
| `XACCT.htrnIdLast` | `TRN.htrn` | verified | last transaction recorded for the account |
| `XMAPACCT.hacct` | `ACCT.hacct` | verified |  |
| `XMAPACCT.hsvc` | `SVC.hsvc` | verified |  |
| `XPAY.hpay` | `PAY.hpay` | verified |  |
