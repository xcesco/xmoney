# Data dictionary


Column-level dictionary of every table in `data/money.sqlite`. Meanings follow the Microsoft Money naming conventions documented in [schema.md](schema.md#naming-conventions). Columns whose meaning could not be established from the conventions or the original `.mny` analysis are explicitly marked *uninterpreted* — XMoney does not invent meanings.


> **Note on amounts.** Jet `MONEY` columns use a ×10000 integer scale, but the Jackcess-based export already divided by 10,000: `data/money.sqlite` stores currency-unit reals (e.g. `TRN.amt`). The XMoney domain `Amount` (Task 002) re-encodes them as ×10000 minor units with a single rounding step; the API serves currency units.


## `ACCT`

Accounts (bank, cash, credit-card, investment): name, currency, institution, open/close dates, balances and interest rates. 104 columns.

*Rows: 67 · Columns: 104*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hacct` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) → `ACCT` |
| `ast` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `at` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `szAls` | TEXT |  |  | string / display name |
| `szFull` | TEXT |  |  | string / display name |
| `hacctRel` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `haddr` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `amtLimit` | REAL |  |  | amount (currency units in this export) |
| `amtOpen` | REAL |  |  | amount (currency units in this export) |
| `amtOpenRec` | REAL |  |  | amount (currency units in this export) |
| `amtEndRec` | REAL |  |  | amount (currency units in this export) |
| `dtOpen` | TEXT |  |  | date (text) |
| `dtEndRec` | TEXT |  |  | date (text) |
| `dtOpenRec` | TEXT |  |  | date (text) |
| `fFavorite` | INTEGER |  |  | boolean flag |
| `fClosed` | INTEGER |  |  | boolean flag |
| `fInRec` | INTEGER |  |  | boolean flag |
| `fTaxRel` | INTEGER |  |  | boolean flag |
| `fRetirement` | INTEGER |  |  | boolean flag |
| `mComment` | TEXT |  |  | memo / free text |
| `hfi` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `FI` |
| `mContact` | TEXT |  |  | memo / free text |
| `mFax` | TEXT |  |  | memo / free text |
| `mVoice` | TEXT |  |  | memo / free text |
| `hcrnc` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `CRNC` |
| `fVatEnabled` | INTEGER |  |  | boolean flag |
| `grp` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fStmtRequested` | INTEGER |  |  | boolean flag |
| `mNum` | TEXT |  |  | memo / free text |
| `fAutobalance` | INTEGER |  |  | boolean flag |
| `fDebtPlan` | INTEGER |  |  | boolean flag |
| `cpm` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dIntRate` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dtIntRateChg` | TEXT |  |  | date (text) |
| `dIntRateChg` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `frqDebtPay` | INTEGER |  |  | boolean flag |
| `cFrqInstDebtPay` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dtNextDebtPay` | TEXT |  |  | date (text) |
| `dPayRateMin` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `amtPayMin` | REAL |  |  | amount (currency units in this export) |
| `amtSpending` | REAL |  |  | amount (currency units in this export) |
| `hcatInterest` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `CAT` |
| `hcatPrincipal` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `CAT` |
| `hcatService` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `CAT` |
| `hcatOpenAdj` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hcatEndAdj` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `fEmpMatch` | INTEGER |  |  | boolean flag |
| `fEmpMatchPost` | INTEGER |  |  | boolean flag |
| `hcatEmpMatch` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hcatEmpMatchPost` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `fAdjustAmtPost` | INTEGER |  |  | boolean flag |
| `amtBalloon` | REAL |  |  | amount (currency units in this export) |
| `amtPI` | REAL |  |  | amount (currency units in this export) |
| `amtPayment` | REAL |  |  | amount (currency units in this export) |
| `frq` | INTEGER |  |  | boolean flag |
| `cFrqInst` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `frqCpd` | INTEGER |  |  | boolean flag |
| `cFrqInstCpd` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `iPmtMax` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `rateUser` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `rateCalc` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `rateAPR` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fCanadian` | INTEGER |  |  | boolean flag |
| `fCoupon` | INTEGER |  |  | boolean flag |
| `fLent` | INTEGER |  |  | boolean flag |
| `fARM` | INTEGER |  |  | boolean flag |
| `dtNextAdj` | TEXT |  |  | date (text) |
| `frqAdj` | INTEGER |  |  | boolean flag |
| `cFrqInstAdj` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `ctrnPartialChecks` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fGotInterest` | INTEGER |  |  | boolean flag |
| `fGotService` | INTEGER |  |  | boolean flag |
| `szIdPrint` | TEXT |  |  | string / display name |
| `mIntraSyncToken` | TEXT |  |  | memo / free text |
| `mRecIntraSyncToken` | TEXT |  |  | memo / free text |
| `mBankMailSyncToken` | TEXT |  |  | memo / free text |
| `mPmtSyncToken` | TEXT |  |  | memo / free text |
| `mRecPmtSyncToken` | TEXT |  |  | memo / free text |
| `mInvMailSyncToken` | TEXT |  |  | memo / free text |
| `lDebtHtrn` | INTEGER |  |  | long integer |
| `dtClose` | TEXT |  |  | date (text) |
| `grfAdvice` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dtCBPost` | TEXT |  |  | date (text) |
| `lCB` | INTEGER |  |  | long integer |
| `olatHint` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dtCBCut` | TEXT |  |  | date (text) |
| `lHcrncOrig` | INTEGER |  |  | long handle (foreign key, Money-internal) |
| `fBusiness` | INTEGER |  |  | boolean flag |
| `lHacctBonus` | INTEGER |  |  | long handle (foreign key, Money-internal) |
| `lHacctMonthly` | INTEGER |  |  | long handle (foreign key, Money-internal) |
| `fTaxExport` | INTEGER |  |  | boolean flag |
| `uat` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dtSerial` | TEXT |  |  | date (text) |
| `fUpdated` | INTEGER |  |  | boolean flag |
| `fWatch` | INTEGER |  |  | boolean flag |
| `fAutoRecon` | INTEGER |  |  | boolean flag |
| `fIueIncomplete` | INTEGER |  |  | boolean flag |
| `amtOpenSaved` | REAL |  |  | amount (currency units in this export) |
| `lHcrncOpenSaved` | INTEGER |  |  | long handle (foreign key, Money-internal) |
| `Balance Sort` | INTEGER |  |  | boolean/blob-ish flag |
| `fAdvAbove` | INTEGER |  |  | boolean flag |
| `amtAdvAbove` | REAL |  |  | amount (currency units in this export) |
| `fAdvBelow` | INTEGER |  |  | boolean flag |
| `amtAdvBelow` | REAL |  |  | amount (currency units in this export) |

## `ADDR`

Addresses (mostly stored as blobs).

*Rows: 44 · Columns: 20*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `haddr` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `addrt` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `mNameUserLast` | TEXT |  |  | memo / free text |
| `mNameUserFirst` | TEXT |  |  | memo / free text |
| `mNameUserMiddle` | TEXT |  |  | memo / free text |
| `mId` | TEXT |  |  | memo / free text |
| `mAddrEmail` | TEXT |  |  | memo / free text |
| `mAddr1` | TEXT |  |  | memo / free text |
| `mAddr2` | TEXT |  |  | memo / free text |
| `mAddr3` | TEXT |  |  | memo / free text |
| `mCity` | TEXT |  |  | memo / free text |
| `mState` | TEXT |  |  | memo / free text |
| `mCountry` | TEXT |  |  | memo / free text |
| `lISOCountry` | INTEGER |  |  | long integer |
| `mPostalCode` | TEXT |  |  | memo / free text |
| `mPhoneHome` | TEXT |  |  | memo / free text |
| `mPhoneWork` | TEXT |  |  | memo / free text |
| `mFax` | TEXT |  |  | memo / free text |
| `mURL` | TEXT |  |  | memo / free text |
| `mFreeForm` | TEXT |  |  | memo / free text |

## `ADV`

Advisor items (unused).

*Rows: 0 · Columns: 7*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hadv` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `lAdvId` | INTEGER |  |  | long integer |
| `lPriority` | INTEGER |  |  | long integer |
| `lStatus` | INTEGER |  |  | long integer |
| `dtTrigger` | TEXT |  |  | date (text) |
| `mText` | TEXT |  |  | memo / free text |
| `dtSerial` | TEXT |  |  | date (text) |

## `ADV_SUM`

Money 'Advisor' online-service summaries.

*Rows: 17 · Columns: 3*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `lAdvId` | INTEGER | yes |  | long integer |
| `dtLatest` | TEXT |  |  | date (text) |
| `cAdv` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |

## `AUTO`

Automatic transactions (unused).

*Rows: 0 · Columns: 7*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hauto` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `szLic` | TEXT |  |  | string / display name |
| `nYear` | INTEGER |  |  | small integer |
| `szMake` | TEXT |  |  | string / display name |
| `dtPutToBiz` | TEXT |  |  | date (text) |
| `szModel` | TEXT |  |  | string / display name |
| `dtSerial` | TEXT |  |  | date (text) |

## `Advisor Important Dates Custom Pool`

Custom pool: advisor important dates (8 rows).

*Rows: 8 · Columns: 8*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hAdvisor Important Dates Custom Pool` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `szFull` | TEXT |  |  | string / display name |
| `szAls` | TEXT |  |  | string / display name |
| `fHidden` | INTEGER |  |  | boolean flag |
| `fChecked` | INTEGER |  |  | boolean flag |
| `szEvent` | TEXT |  |  | string / display name |
| `dtDate` | TEXT |  |  | date (text) |
| `dtLastTrgrd` | TEXT |  |  | date (text) |

## `BGT`

Budgets (1 row, no amounts filled in).

*Rows: 1 · Columns: 6*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hbgt` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `szFull` | TEXT |  |  | string / display name |
| `bf` | INTEGER |  |  | boolean/blob-ish flag |
| `dtStart` | TEXT |  |  | date (text) |
| `dtEnd` | TEXT |  |  | date (text) |
| `dtSerial` | TEXT |  |  | date (text) |

## `BGT_ITM`

Budget items (5 rows, zero amounts).

*Rows: 5 · Columns: 21*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hbgtitm` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `hbgt` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hcat` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `CAT` |
| `szFull` | TEXT |  |  | string / display name |
| `bit` | INTEGER |  |  | boolean/blob-ish flag |
| `bif` | INTEGER |  |  | boolean/blob-ish flag |
| `amtMonthly` | REAL |  |  | amount (currency units in this export) |
| `amtOccasional` | REAL |  |  | amount (currency units in this export) |
| `amt1` | REAL |  |  | amount (currency units in this export) |
| `amt2` | REAL |  |  | amount (currency units in this export) |
| `amt3` | REAL |  |  | amount (currency units in this export) |
| `amt4` | REAL |  |  | amount (currency units in this export) |
| `amt5` | REAL |  |  | amount (currency units in this export) |
| `amt6` | REAL |  |  | amount (currency units in this export) |
| `amt7` | REAL |  |  | amount (currency units in this export) |
| `amt8` | REAL |  |  | amount (currency units in this export) |
| `amt9` | REAL |  |  | amount (currency units in this export) |
| `amt10` | REAL |  |  | amount (currency units in this export) |
| `amt11` | REAL |  |  | amount (currency units in this export) |
| `amt12` | REAL |  |  | amount (currency units in this export) |
| `dtSerial` | TEXT |  |  | date (text) |

## `CAT`

Categories: hierarchical spend/income categories (346 rows, 344 with a parent). Fields: szFull/szAls names, hcatParent hierarchy, nLevel, fTax.

*Rows: 346 · Columns: 20*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hcat` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) → `CAT` |
| `hct` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `nLevel` | INTEGER |  |  | small integer |
| `hcatParent` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `CAT` |
| `szFull` | TEXT |  |  | string / display name |
| `szAls` | TEXT |  |  | string / display name |
| `mComment` | TEXT |  |  | memo / free text |
| `fCalc` | INTEGER |  |  | boolean flag |
| `amtTotal` | REAL |  |  | amount (currency units in this export) |
| `fTax` | INTEGER |  |  | boolean flag |
| `dVat` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `lConcept` | INTEGER |  |  | long integer |
| `lType` | INTEGER |  |  | long integer |
| `fBusiness` | INTEGER |  |  | boolean flag |
| `dtSerial` | TEXT |  |  | date (text) |
| `fAdvChart` | INTEGER |  |  | boolean flag |
| `fAdvOvr` | INTEGER |  |  | boolean flag |
| `amtAdvOvr` | REAL |  |  | amount (currency units in this export) |
| `fAdvBdgt` | INTEGER |  |  | boolean flag |
| `fAdvClose` | INTEGER |  |  | boolean flag |

## `CESRC`

Central online sources (unused).

*Rows: 0 · Columns: 3*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `ceobjt` | INTEGER | yes |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `lHobj` | INTEGER | yes |  | long handle (foreign key, Money-internal) |
| `ceoId` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |

## `CLI`

Custom lists (contains the 'Money98' lineage record).

*Rows: 2 · Columns: 2*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hcli` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `szFull` | TEXT |  |  | string / display name |

## `CLI_DAT`

Custom-list data (blobs).

*Rows: 98 · Columns: 5*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hclidat` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `hcli` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `idData` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `oft` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `rgbVal` | BLOB |  |  | *uninterpreted* (no Money convention matched; kept as-is) |

## `CNTRY`

Countries: ISO code, default currency, euro-convertibility flags.

*Rows: 43 · Columns: 8*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hcntry` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) → `CNTRY` |
| `szFull` | TEXT |  |  | string / display name |
| `szCode` | TEXT |  |  | string / display name |
| `hcrncDef` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `fEuroConvertible` | INTEGER |  |  | boolean flag |
| `fEuroConverted` | INTEGER |  |  | boolean flag |
| `fOnlineEnabled` | INTEGER |  |  | boolean flag |
| `dtSerial` | TEXT |  |  | date (text) |

## `CRIT`

Criteria/filters of the saved views (hview, operator, value blob).

*Rows: 3655 · Columns: 10*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hcrit` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `hview` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `VIEW` |
| `ifc` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `bop` | INTEGER |  |  | boolean/blob-ish flag |
| `hitm` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `ITM` |
| `critt` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cop` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `hviewSub` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `vart` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `rgbVar` | BLOB |  |  | *uninterpreted* (no Money convention matched; kept as-is) |

## `CRNC`

Currencies: name, ISO code, symbol, display format (blob). ITL and EUR are the currencies used by this file.

*Rows: 44 · Columns: 8*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hcrnc` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) → `CRNC` |
| `szName` | TEXT |  |  | string / display name |
| `lcid` | INTEGER |  |  | long integer |
| `rgbFormat` | BLOB |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `szIsoCode` | TEXT |  |  | string / display name |
| `szSymbol` | TEXT |  |  | string / display name |
| `fOnline` | INTEGER |  |  | boolean flag |
| `dtSerial` | TEXT |  |  | date (text) |

## `CRNC_EXCHG`

Fixed exchange rates effective 2001-01-10 (EUR against the pre-euro European currencies, incl. ITL 1936.27).

*Rows: 11 · Columns: 5*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hcrncFrom` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `hcrncTo` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `rate` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dt` | TEXT |  |  | date (text) |
| `fReversed` | INTEGER |  |  | boolean flag |

## `CT`

Single metadata row ('Categoria', fldTrn handle column).

*Rows: 1 · Columns: 6*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hct` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `szFull` | TEXT |  |  | string / display name |
| `fldTrn` | INTEGER |  |  | boolean flag |
| `szFullAlt` | TEXT |  |  | string / display name |
| `ctid` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dtSerial` | TEXT |  |  | date (text) |

## `DHD`

File header: file GUID, locale (1040 = it-IT), default currency (hcrnc), report/tax categories.

*Rows: 1 · Columns: 25*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `dhd` | INTEGER | yes |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `wMagic` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cchDec` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `szBackup` | TEXT |  |  | string / display name |
| `lcid` | INTEGER |  |  | long integer |
| `hcatServiceLast` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hcatIntEarnLast` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hcatIntPaidLast` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hcatOpenAdjLast` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hcatEndAdjLast` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hcrncCur` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `grfVersion` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `ast` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `olidMac` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `hcrncDef` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hfiLast` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hcatCG` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hcatIntTax` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hcatIntNoTax` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hcatDiv` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hcatCGDist` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hcatESO` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `mguidFile` | TEXT |  |  | memo / free text |
| `dtExpire` | TEXT |  |  | date (text) |
| `rgbNhdata` | BLOB |  |  | *uninterpreted* (no Money convention matched; kept as-is) |

## `FI`

Financial institutions (banks, post office, ...): szFull name and institution type.

*Rows: 42 · Columns: 33*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hfi` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) → `FI` |
| `szFull` | TEXT |  |  | string / display name |
| `haddr` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `grfsvcSupported` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fHidden` | INTEGER |  |  | boolean flag |
| `mComment` | TEXT |  |  | memo / free text |
| `szBdsId` | TEXT |  |  | string / display name |
| `fit` | INTEGER |  |  | boolean flag |
| `mBdsLookup` | TEXT |  |  | memo / free text |
| `fOEMDisabled` | INTEGER |  |  | boolean flag |
| `mActiveStmtURL` | TEXT |  |  | memo / free text |
| `mLogoLPath` | TEXT |  |  | memo / free text |
| `mLogoSPath` | TEXT |  |  | memo / free text |
| `mBankAdPath` | TEXT |  |  | memo / free text |
| `mBankAdURL` | TEXT |  |  | memo / free text |
| `dtLastBdsUpdate` | TEXT |  |  | date (text) |
| `fBdsUpdate` | INTEGER |  |  | boolean flag |
| `mTradingURL` | TEXT |  |  | memo / free text |
| `haddrPOL` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `mNewsURL` | TEXT |  |  | memo / free text |
| `mWebPayURL` | TEXT |  |  | memo / free text |
| `mWebSignupURL` | TEXT |  |  | memo / free text |
| `mWebServicesURL` | TEXT |  |  | memo / free text |
| `mSetupFileURL` | TEXT |  |  | memo / free text |
| `mUrlMNN` | TEXT |  |  | memo / free text |
| `szUIDLabel` | TEXT |  |  | string / display name |
| `szPwdLabel` | TEXT |  |  | string / display name |
| `fMatchedFIP` | INTEGER |  |  | boolean flag |
| `fipdrv` | INTEGER |  |  | boolean flag |
| `dtSerial` | TEXT |  |  | date (text) |
| `rgbLogoL` | BLOB |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `rgbLogoS` | BLOB |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fDisallowThirdParty` | INTEGER |  |  | boolean flag |

## `ITM`

Field definitions of the custom pools.

*Rows: 101 · Columns: 16*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hitm` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) → `ITM` |
| `hcli` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `lt` | INTEGER |  |  | long integer |
| `ft` | INTEGER |  |  | boolean flag |
| `fr` | INTEGER |  |  | boolean flag |
| `szName` | TEXT |  |  | string / display name |
| `tblPool` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `tblPhys` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `icolPhys` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `lMatch` | INTEGER |  |  | long integer |
| `tblFrom` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `icolFrom` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `tblSrc` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `grfopt` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `mIndex` | TEXT |  |  | memo / free text |
| `rgbStats` | BLOB |  |  | *uninterpreted* (no Money convention matched; kept as-is) |

## `IVTY`

Investment transactions (unused).

*Rows: 0 · Columns: 8*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hivty` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `hprod` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `ivtyt` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dt` | TEXT |  |  | date (text) |
| `dQty` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dPrice` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `mMemo` | TEXT |  |  | memo / free text |
| `dtSerial` | TEXT |  |  | date (text) |

## `Inventory Custom Pool`

Custom pool: inventory columns (empty).

*Rows: 0 · Columns: 14*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hInventory Custom Pool` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `szFull` | TEXT |  |  | string / display name |
| `szAls` | TEXT |  |  | string / display name |
| `fHidden` | INTEGER |  |  | boolean flag |
| `szLocation` | TEXT |  |  | string / display name |
| `szMake` | TEXT |  |  | string / display name |
| `szSerial` | TEXT |  |  | string / display name |
| `szStore` | TEXT |  |  | string / display name |
| `szNote` | TEXT |  |  | string / display name |
| `dt` | TEXT |  |  | date (text) |
| `cyPrice` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cyReplace` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cyValue` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `lType` | INTEGER |  |  | long integer |

## `LOT`

Purchase lots (unused).

*Rows: 0 · Columns: 16*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hlot` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `htrnBuy` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `htrnSell` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `qty` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `hacct` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `ACCT` |
| `hsec` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `SEC` |
| `dtBuy` | TEXT |  |  | date (text) |
| `dtSell` | TEXT |  |  | date (text) |
| `hlotOpen` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hlotLink` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `lott` | INTEGER |  |  | long integer |
| `htrnOpen` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `htrnClose` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `dtOpen` | TEXT |  |  | date (text) |
| `dtClose` | TEXT |  |  | date (text) |
| `dtSerial` | TEXT |  |  | date (text) |

## `LSTEP`

Lot steps (unused).

*Rows: 0 · Columns: 10*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hstep` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `hacctLoan` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hstepNext` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `dtEnd` | TEXT |  |  | date (text) |
| `dtAmortEnd` | TEXT |  |  | date (text) |
| `dRateCalc` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dRateUser` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `amtPI` | REAL |  |  | amount (currency units in this export) |
| `amtPayment` | REAL |  |  | amount (currency units in this export) |
| `dtSerial` | TEXT |  |  | date (text) |

## `MAIL`

E-mail integration (unused).

*Rows: 0 · Columns: 12*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hmail` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `mt` | INTEGER |  |  | memo / free text |
| `fToFi` | INTEGER |  |  | boolean flag |
| `olst` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `mTo` | TEXT |  |  | memo / free text |
| `mFrom` | TEXT |  |  | memo / free text |
| `mSubject` | TEXT |  |  | memo / free text |
| `mBody` | TEXT |  |  | memo / free text |
| `hacct` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `ACCT` |
| `ltrn` | INTEGER |  |  | long integer |
| `hfi` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `FI` |
| `dtSerial` | TEXT |  |  | date (text) |

## `MCSRC`

Money-centre sources (unused).

*Rows: 0 · Columns: 8*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hmcsrc` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `objt` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `lHobj` | INTEGER |  |  | long handle (foreign key, Money-internal) |
| `mcoId` | INTEGER |  |  | memo / free text |
| `fDeleted` | INTEGER |  |  | boolean flag |
| `dtDeleted` | TEXT |  |  | date (text) |
| `mcoIdAcct` | INTEGER |  |  | memo / free text |
| `mcoIdSoq` | INTEGER |  |  | memo / free text |

## `PAY`

Payees / counters: merchants and persons a transaction is paid to. hpay is the payee handle used by TRN.

*Rows: 203 · Columns: 33*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hpay` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) → `PAY` |
| `hpayParent` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `haddr` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `mComment` | TEXT |  |  | memo / free text |
| `fHidden` | INTEGER |  |  | boolean flag |
| `szAls` | TEXT |  |  | string / display name |
| `szFull` | TEXT |  |  | string / display name |
| `mAcctNum` | TEXT |  |  | memo / free text |
| `mBankId` | TEXT |  |  | memo / free text |
| `mBranchId` | TEXT |  |  | memo / free text |
| `mUserAcctAtPay` | TEXT |  |  | memo / free text |
| `mIntlChkSum` | TEXT |  |  | memo / free text |
| `mCompanyName` | TEXT |  |  | memo / free text |
| `mContact` | TEXT |  |  | memo / free text |
| `haddrBill` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `haddrShip` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `mCellPhone` | TEXT |  |  | memo / free text |
| `mPager` | TEXT |  |  | memo / free text |
| `mWebPage` | TEXT |  |  | memo / free text |
| `terms` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `mPmtType` | TEXT |  |  | memo / free text |
| `mCCNum` | TEXT |  |  | memo / free text |
| `dtCCExp` | TEXT |  |  | date (text) |
| `dDiscount` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dRateTax` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fVendor` | INTEGER |  |  | boolean flag |
| `fCust` | INTEGER |  |  | boolean flag |
| `rgbEntryId` | BLOB |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dtLastModified` | TEXT |  |  | date (text) |
| `lContactData` | INTEGER |  |  | long integer |
| `shippref` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fNoRecurringBill` | INTEGER |  |  | boolean flag |
| `dtSerial` | TEXT |  |  | date (text) |

## `PMT`

Recurring payments (unused).

*Rows: 0 · Columns: 8*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hpmt` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `hcust` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `htrnInvoice` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `htrnPmt` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `dtInvoice` | TEXT |  |  | date (text) |
| `dtPmt` | TEXT |  |  | date (text) |
| `amt` | REAL |  |  | amount (currency units in this export) |
| `dtSerial` | TEXT |  |  | date (text) |

## `PORT_REC`

Portfolio records (unused).

*Rows: 0 · Columns: 14*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hportrec` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `hacct` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `ACCT` |
| `hsec` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `SEC` |
| `fPostponed` | INTEGER |  |  | boolean flag |
| `fSelected` | INTEGER |  |  | boolean flag |
| `amtUser` | REAL |  |  | amount (currency units in this export) |
| `amtEmplyer` | REAL |  |  | amount (currency units in this export) |
| `amtDividend` | REAL |  |  | amount (currency units in this export) |
| `amtInterest` | REAL |  |  | amount (currency units in this export) |
| `amt` | REAL |  |  | amount (currency units in this export) |
| `dPrice` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dQty` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fFract` | INTEGER |  |  | boolean flag |
| `dtSerial` | TEXT |  |  | date (text) |

## `POS_STMT`

Position statements (unused).

*Rows: 0 · Columns: 14*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hposstmt` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `hacct` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `ACCT` |
| `mUIDType` | TEXT |  |  | memo / free text |
| `mUID` | TEXT |  |  | memo / free text |
| `szFull` | TEXT |  |  | string / display name |
| `dUnitPrice` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `szSymbol` | TEXT |  |  | string / display name |
| `sct` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `qty` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `amtPar` | REAL |  |  | amount (currency units in this export) |
| `dtMaturity` | TEXT |  |  | date (text) |
| `fProcessed` | INTEGER |  |  | boolean flag |
| `dtAsOf` | TEXT |  |  | date (text) |
| `dtSerial` | TEXT |  |  | date (text) |

## `PRODUCT`

Insurance/products (unused).

*Rows: 0 · Columns: 12*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hproduct` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `szFull` | TEXT |  |  | string / display name |
| `hcat` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `CAT` |
| `dPrice` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fService` | INTEGER |  |  | boolean flag |
| `mDesc` | TEXT |  |  | memo / free text |
| `dCost` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fTaxable` | INTEGER |  |  | boolean flag |
| `fHidden` | INTEGER |  |  | boolean flag |
| `fTrackInv` | INTEGER |  |  | boolean flag |
| `dtSerial` | TEXT |  |  | date (text) |
| `szPartNum` | TEXT |  |  | string / display name |

## `PROJ`

Projections (unused).

*Rows: 0 · Columns: 6*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hproj` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `szFull` | TEXT |  |  | string / display name |
| `dtStart` | TEXT |  |  | date (text) |
| `dtEnd` | TEXT |  |  | date (text) |
| `mDesc` | TEXT |  |  | memo / free text |
| `dtSerial` | TEXT |  |  | date (text) |

## `PROV`

Online-service providers.

*Rows: 43 · Columns: 38*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hprov` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `szFull` | TEXT |  |  | string / display name |
| `haddr` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `fNotify` | INTEGER |  |  | boolean flag |
| `fHidden` | INTEGER |  |  | boolean flag |
| `rgbAnon` | BLOB |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `grfsvcSupported` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `mclsidSubstituteComm` | TEXT |  |  | memo / free text |
| `mclsidEnumButton` | TEXT |  |  | memo / free text |
| `mclsidUserInterface` | TEXT |  |  | memo / free text |
| `mclsidCapPayMail` | TEXT |  |  | memo / free text |
| `mclsidCapBankMail` | TEXT |  |  | memo / free text |
| `mclsidCapAccount` | TEXT |  |  | memo / free text |
| `mclsidCapPayment` | TEXT |  |  | memo / free text |
| `mclsidCapFundsTransfer` | TEXT |  |  | memo / free text |
| `mclsidCapInterbankTransfer` | TEXT |  |  | memo / free text |
| `mclsidCapQuotes` | TEXT |  |  | memo / free text |
| `mclsidCapStatement` | TEXT |  |  | memo / free text |
| `mclsidValPayment` | TEXT |  |  | memo / free text |
| `mclsidValFundsTransfer` | TEXT |  |  | memo / free text |
| `mclsidValInterbankTransfer` | TEXT |  |  | memo / free text |
| `fIsXS` | INTEGER |  |  | boolean flag |
| `fInternet` | INTEGER |  |  | boolean flag |
| `mclsidProvSession` | TEXT |  |  | memo / free text |
| `mRasConnectoid` | TEXT |  |  | memo / free text |
| `mRasPhoneNum` | TEXT |  |  | memo / free text |
| `mclsidCommOverride` | TEXT |  |  | memo / free text |
| `szOFXVer` | TEXT |  |  | string / display name |
| `mclsidValMail` | TEXT |  |  | memo / free text |
| `szSubstituteCommName` | TEXT |  |  | string / display name |
| `dtSerial` | TEXT |  |  | date (text) |
| `mIniGuid` | TEXT |  |  | memo / free text |
| `oldt` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dtIniEntry` | TEXT |  |  | date (text) |
| `dtMnnFile` | TEXT |  |  | date (text) |
| `fOSURequired` | INTEGER |  |  | boolean flag |
| `mUIDLabel` | TEXT |  |  | memo / free text |
| `mPwdLabel` | TEXT |  |  | memo / free text |

## `PROV_FI`

Provider <-> financial-institution links with capabilities.

*Rows: 43 · Columns: 49*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hprovfi` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `hprov` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hfi` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `FI` |
| `mBdsProvGuid` | TEXT |  |  | memo / free text |
| `fCallInProgress` | INTEGER |  |  | boolean flag |
| `haddr` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `mProvBankId` | TEXT |  |  | memo / free text |
| `fNotify` | INTEGER |  |  | boolean flag |
| `mProvUserId` | TEXT |  |  | memo / free text |
| `dtLastCall` | TEXT |  |  | date (text) |
| `grfsvcSelected` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `olsetup` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `mProvIniPath` | TEXT |  |  | memo / free text |
| `mPayeeSyncToken` | TEXT |  |  | memo / free text |
| `mMailSyncToken` | TEXT |  |  | memo / free text |
| `dtLastAcctUp` | TEXT |  |  | date (text) |
| `fStandAloneBillpay` | INTEGER |  |  | boolean flag |
| `fPinChg` | INTEGER |  |  | boolean flag |
| `mFileId` | TEXT |  |  | memo / free text |
| `mSessId` | TEXT |  |  | memo / free text |
| `grfProvCap` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `grfBankCap` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `grfPmtCap` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `grfInvCap` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cPinMin` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cPinMax` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cDfltDaysWith` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cDfltDaysToPay` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cIntraDfltDaysWith` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cIntraDfltDaysToPay` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cXferDfltDaysWith` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cXferDfltDaysToPay` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cIdDfltDaysWith` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cIdDfltDaysToPay` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `mFiURL` | TEXT |  |  | memo / free text |
| `mShortName` | TEXT |  |  | memo / free text |
| `mInfoHtmlPath` | TEXT |  |  | memo / free text |
| `mSignupURL` | TEXT |  |  | memo / free text |
| `mSetupFileURL` | TEXT |  |  | memo / free text |
| `mPmtMailSyncToken` | TEXT |  |  | memo / free text |
| `mTan` | TEXT |  |  | memo / free text |
| `mFileUID` | TEXT |  |  | memo / free text |
| `rgbSendFileBackup` | BLOB |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `rgbReceiveFileBackup` | BLOB |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `mBrokerId` | TEXT |  |  | memo / free text |
| `mAcctSyncToken` | TEXT |  |  | memo / free text |
| `fSelected` | INTEGER |  |  | boolean flag |
| `mPca` | TEXT |  |  | memo / free text |
| `dtSerial` | TEXT |  |  | date (text) |

## `PROV_FI_PAY`

Provider bill-pay links (unused).

*Rows: 0 · Columns: 14*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hprovpayfi` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `hprov` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hpay` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `PAY` |
| `hfi` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `FI` |
| `haddr` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `fNotify` | INTEGER |  |  | boolean flag |
| `fNew` | INTEGER |  |  | boolean flag |
| `mPayID` | TEXT |  |  | memo / free text |
| `cdayToPayPre` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cdayToPayPost` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `rgbAnon` | BLOB |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `mPayListId` | TEXT |  |  | memo / free text |
| `pmtt` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dtSerial` | TEXT |  |  | date (text) |

## `Portfolio View Custom Pool`

Custom pool: portfolio view columns (5 rows).

*Rows: 5 · Columns: 14*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hPortfolio View Custom Pool` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `szFull` | TEXT |  |  | string / display name |
| `szAls` | TEXT |  |  | string / display name |
| `fHidden` | INTEGER |  |  | boolean flag |
| `lDefinedView` | INTEGER |  |  | long integer |
| `lGroupType` | INTEGER |  |  | long integer |
| `lSortField` | INTEGER |  |  | long integer |
| `hviewAcctSelect` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `rbgHeaderCollapesState` | BLOB |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `rgbAcctSorting` | BLOB |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fAscending` | INTEGER |  |  | boolean flag |
| `rgbPortFieldInfo` | BLOB |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cbPortFieldInfo` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `rgbFieldWidth` | BLOB |  |  | *uninterpreted* (no Money convention matched; kept as-is) |

## `Report Custom Pool`

Custom pool: user-defined report columns (14 rows).

*Rows: 14 · Columns: 10*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hReport Custom Pool` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `szFull` | TEXT |  |  | string / display name |
| `szAls` | TEXT |  |  | string / display name |
| `fHidden` | INTEGER |  |  | boolean flag |
| `rptType` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `rptSub` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `tvTrans` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `rgbSRPT` | BLOB |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `szTitle` | TEXT |  |  | string / display name |
| `grfView` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |

## `SEC`

Securities: stocks, bonds, funds, indices (64 rows). Symbol, type, currency, country, maturity, coupon rate, rating, watch-list and quote-download flags.

*Rows: 64 · Columns: 65*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hsec` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) → `SEC` |
| `szExchg` | TEXT |  |  | string / display name |
| `szFull` | TEXT |  |  | string / display name |
| `szSymbol` | TEXT |  |  | string / display name |
| `mComment` | TEXT |  |  | memo / free text |
| `amt` | REAL |  |  | amount (currency units in this export) |
| `dtMaturity` | TEXT |  |  | date (text) |
| `dtSplit` | TEXT |  |  | date (text) |
| `sct` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fHidden` | INTEGER |  |  | boolean flag |
| `fTaxExempt` | INTEGER |  |  | boolean flag |
| `sic` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fOLQuotes` | INTEGER |  |  | boolean flag |
| `mUIDType` | TEXT |  |  | memo / free text |
| `mUID` | TEXT |  |  | memo / free text |
| `dtLastHistQuote` | TEXT |  |  | date (text) |
| `fGetHistQuotes` | INTEGER |  |  | boolean flag |
| `d52WeekHigh` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `d52WeekLow` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dSharesOutstanding` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cbt` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `hcrnc` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `CRNC` |
| `hcntry` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `CNTRY` |
| `fEuroPriceDownloaded` | INTEGER |  |  | boolean flag |
| `fEuroDialogDisabled` | INTEGER |  |  | boolean flag |
| `fWatch` | INTEGER |  |  | boolean flag |
| `dCapitalization` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `hsecLink` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `dIntRate` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `frqIntPmt` | INTEGER |  |  | boolean flag |
| `cFrqInstIntPmt` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `sctsub` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `rating` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dtCall` | TEXT |  |  | date (text) |
| `szIssuer` | TEXT |  |  | string / display name |
| `dtLastUpdate` | TEXT |  |  | date (text) |
| `dtFYI` | TEXT |  |  | date (text) |
| `dBid` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dAsk` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dBeta` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dPercentCash` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dPercentEquity` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dPercentDebt` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dPercentOther` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dDividendYield` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dTargetHigh` | REAL |  |  | date (text) |
| `dTargetLow` | REAL |  |  | date (text) |
| `amtEPS` | REAL |  |  | amount (currency units in this export) |
| `size` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dtFYILastRead` | TEXT |  |  | date (text) |
| `dtNewsLastRead` | TEXT |  |  | date (text) |
| `dtNews` | TEXT |  |  | date (text) |
| `sat` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dPercentStockS` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dPercentStockM` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dPercentStockL` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fViewInCrnc` | INTEGER |  |  | boolean flag |
| `dtSerial` | TEXT |  |  | date (text) |
| `mCusip` | TEXT |  |  | memo / free text |
| `mNewsURL` | TEXT |  |  | memo / free text |
| `fAdvHigh` | INTEGER |  |  | boolean flag |
| `amtAdvHigh` | REAL |  |  | amount (currency units in this export) |
| `fAdvLow` | INTEGER |  |  | boolean flag |
| `amtAdvLow` | REAL |  |  | amount (currency units in this export) |
| `dAdvLast` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |

## `SEC_SPLIT`

Security splits (unused).

*Rows: 0 · Columns: 6*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hss` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `cshrPre` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cshrPost` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dtRecord` | TEXT |  |  | date (text) |
| `dPriceSplit` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fFractSplit` | INTEGER |  |  | boolean flag |

## `SIC`

Standard Industrial Classification codes mapped to categories (sic -> hcat).

*Rows: 127 · Columns: 2*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `sic` | INTEGER | yes |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `hcat` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `CAT` |

## `SOQ`

Security quantity per account (stock positions).

*Rows: 4 · Columns: 7*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hsoq` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `hsec` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `SEC` |
| `hacct` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `ACCT` |
| `dQty` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `mcoId` | INTEGER |  |  | memo / free text |
| `dtSerial` | TEXT |  |  | date (text) |
| `fUpdated` | INTEGER |  |  | boolean flag |

## `SP`

Security price history downloaded by Money (date, price, volume, source).

*Rows: 12 · Columns: 23*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hsp` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `hsec` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `SEC` |
| `dt` | TEXT |  |  | date (text) |
| `src` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dPrice` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fFractPrice` | INTEGER |  |  | boolean flag |
| `dStrike` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fFractStrike` | INTEGER |  |  | boolean flag |
| `dOpen` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fFractOpen` | INTEGER |  |  | boolean flag |
| `dHigh` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fFractHigh` | INTEGER |  |  | boolean flag |
| `dLow` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fFractLow` | INTEGER |  |  | boolean flag |
| `dPE` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fFractPE` | INTEGER |  |  | boolean flag |
| `dtExpire` | TEXT |  |  | date (text) |
| `fClosing` | INTEGER |  |  | boolean flag |
| `vol` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `hss` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `dChange` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fFractChange` | INTEGER |  |  | boolean flag |
| `dtSerial` | TEXT |  |  | date (text) |

## `STMT`

Account statements (unused).

*Rows: 0 · Columns: 56*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hstmt` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `hacct` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `ACCT` |
| `atTo` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `amtLastStmt` | REAL |  |  | amount (currency units in this export) |
| `mBranchIdTo` | TEXT |  |  | memo / free text |
| `mBankIdTo` | TEXT |  |  | memo / free text |
| `mPayId` | TEXT |  |  | memo / free text |
| `dtPost` | TEXT |  |  | date (text) |
| `szNamePay` | TEXT |  |  | string / display name |
| `amt` | REAL |  |  | amount (currency units in this export) |
| `mMemo` | TEXT |  |  | memo / free text |
| `mProvId` | TEXT |  |  | memo / free text |
| `oltt` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `szId` | TEXT |  |  | string / display name |
| `mFiStmtId` | TEXT |  |  | memo / free text |
| `sic` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cs` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `frq` | INTEGER |  |  | boolean flag |
| `cFrqInst` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cpmtsOL` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `mApayModelId` | TEXT |  |  | memo / free text |
| `mUserAcctAtPay` | TEXT |  |  | memo / free text |
| `mClientId` | TEXT |  |  | memo / free text |
| `haddr` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `stmtt` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `sct` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dUnitPrice` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `mUIDType` | TEXT |  |  | memo / free text |
| `szSecName` | TEXT |  |  | string / display name |
| `mUID` | TEXT |  |  | memo / free text |
| `szSecSymbol` | TEXT |  |  | string / display name |
| `dtTrade` | TEXT |  |  | date (text) |
| `act` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `amtCommission` | REAL |  |  | amount (currency units in this export) |
| `inct` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `lott` | INTEGER |  |  | long integer |
| `cshrPre` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cshrPost` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cshrNumerator` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cshrDenominator` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dtSettle` | TEXT |  |  | date (text) |
| `qty` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `amtPar` | REAL |  |  | amount (currency units in this export) |
| `dtMaturity` | TEXT |  |  | date (text) |
| `mIntlChkSumTo` | TEXT |  |  | memo / free text |
| `grfEbppFlags` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `mEbppPmtId` | TEXT |  |  | memo / free text |
| `mNumAcctTo` | TEXT |  |  | memo / free text |
| `lHtrnRel` | INTEGER |  |  | long handle (foreign key, Money-internal) |
| `lHpayRel` | INTEGER |  |  | long handle (foreign key, Money-internal) |
| `dtSerial` | TEXT |  |  | date (text) |
| `lHcrncUser` | INTEGER |  |  | long handle (foreign key, Money-internal) → `CRNC` |
| `amtUser` | REAL |  |  | amount (currency units in this export) |
| `amtCmnUser` | REAL |  |  | amount (currency units in this export) |
| `amtParUser` | REAL |  |  | amount (currency units in this export) |
| `amtLastStmtUser` | REAL |  |  | amount (currency units in this export) |

## `SVC`

Services (unused).

*Rows: 0 · Columns: 23*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hsvc` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `hacct` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `ACCT` |
| `hprov` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `grfsvcCurrent` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `grfsvcOld` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `grfsvcPending` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fNotify` | INTEGER |  |  | boolean flag |
| `fNew` | INTEGER |  |  | boolean flag |
| `rgbAnonAcct` | BLOB |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `amtLastStmt` | REAL |  |  | amount (currency units in this export) |
| `dtLastStmtDown` | TEXT |  |  | date (text) |
| `olat` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `mAcctNumAlias` | TEXT |  |  | memo / free text |
| `mBankId` | TEXT |  |  | memo / free text |
| `mBranchId` | TEXT |  |  | memo / free text |
| `mIntlChkSum` | TEXT |  |  | memo / free text |
| `dtSerial` | TEXT |  |  | date (text) |
| `mStmtSyncToken` | TEXT |  |  | memo / free text |
| `mIntraSyncToken` | TEXT |  |  | memo / free text |
| `mBankmailSyncToken` | TEXT |  |  | memo / free text |
| `mPmtSyncToken` | TEXT |  |  | memo / free text |
| `mRecPmtSyncToken` | TEXT |  |  | memo / free text |
| `mInvMailSyncToken` | TEXT |  |  | memo / free text |

## `TAXLINE`

Tax lines (unused).

*Rows: 0 · Columns: 7*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `htaxline` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `txn` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `txcpy` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fInclude` | INTEGER |  |  | boolean flag |
| `tds` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `lHobjLine` | INTEGER |  |  | long handle (foreign key, Money-internal) |
| `dtSerial` | TEXT |  |  | date (text) |

## `TMI`

Tax mapping items (unused).

*Rows: 0 · Columns: 9*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `htmi` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `hpay` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `PAY` |
| `hproduct` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `dtStart` | TEXT |  |  | date (text) |
| `dtEnd` | TEXT |  |  | date (text) |
| `dHours` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dRate` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `mDesc` | TEXT |  |  | memo / free text |
| `dtSerial` | TEXT |  |  | date (text) |

## `TRIP`

Trip/vehicle tracking (unused).

*Rows: 0 · Columns: 13*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `htrip` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `hauto` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `dtStart` | TEXT |  |  | date (text) |
| `dtEnd` | TEXT |  |  | date (text) |
| `mDest` | TEXT |  |  | memo / free text |
| `mContact` | TEXT |  |  | memo / free text |
| `mPurpose` | TEXT |  |  | memo / free text |
| `iOdoStart` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `iOdoEnd` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cOdoNet` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `tut` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `amtFees` | REAL |  |  | amount (currency units in this export) |
| `dtSerial` | TEXT |  |  | date (text) |

## `TRN`

Transactions (the heart of the file, ~13k rows): account (hacct), category (hcat), payee (hpay — NOT lHpay), date (dt), amount (amt, in the account currency), VAT (amtVat), memo, security (hsec), recurrence fields, original-currency amount (lHcrncUser/amtUser).

*Rows: 12988 · Columns: 47*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `htrn` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) → `TRN` |
| `hacct` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `ACCT` |
| `hacctLink` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hpay` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `PAY` |
| `dt` | TEXT |  |  | date (text) |
| `dtSent` | TEXT |  |  | date (text) |
| `dtCleared` | TEXT |  |  | date (text) |
| `dtPost` | TEXT |  |  | date (text) |
| `cs` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `hsec` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `SEC` |
| `amt` | REAL |  |  | amount (currency units in this export) |
| `szId` | TEXT |  |  | string / display name |
| `hcat` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `CAT` |
| `frq` | INTEGER |  |  | boolean flag |
| `fDefPmt` | INTEGER |  |  | boolean flag |
| `mMemo` | TEXT |  |  | memo / free text |
| `oltt` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `grfEntryMethods` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `ps` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `amtVat` | REAL |  |  | amount (currency units in this export) |
| `grftt` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `act` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cFrqInst` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `hcls1` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hcls2` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `fPrint` | INTEGER |  |  | boolean flag |
| `mFiStmtId` | TEXT |  |  | memo / free text |
| `olst` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fDebtPlan` | INTEGER |  |  | boolean flag |
| `grfstem` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cpmtsRemaining` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `instt` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `htrnSrc` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `payt` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `grftf` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `lHtxsrc` | INTEGER |  |  | long handle (foreign key, Money-internal) |
| `lHcrncUser` | INTEGER |  |  | long handle (foreign key, Money-internal) → `CRNC` |
| `amtUser` | REAL |  |  | amount (currency units in this export) |
| `amtVATUser` | REAL |  |  | amount (currency units in this export) |
| `tef` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fRefund` | INTEGER |  |  | boolean flag |
| `fReimburse` | INTEGER |  |  | boolean flag |
| `dtSerial` | TEXT |  |  | date (text) |
| `fUpdated` | INTEGER |  |  | boolean flag |
| `fCCPmt` | INTEGER |  |  | boolean flag |
| `fDefBillAmt` | INTEGER |  |  | boolean flag |
| `fDefBillDate` | INTEGER |  |  | boolean flag |

## `TRN_INV`

Investment detail per transaction (price, quantity, lot).

*Rows: 2 · Columns: 8*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `htrn` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) → `TRN` |
| `dPrice` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `qty` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `amtCmn` | REAL |  |  | amount (currency units in this export) |
| `fFract` | INTEGER |  |  | boolean flag |
| `lott` | INTEGER |  |  | long integer |
| `amtCmnUser` | REAL |  |  | amount (currency units in this export) |
| `amtInt` | REAL |  |  | amount (currency units in this export) |

## `TRN_INVOICE`

Transaction invoices (unused).

*Rows: 0 · Columns: 23*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `htrn` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) → `TRN` |
| `dtShip` | TEXT |  |  | date (text) |
| `dtDue` | TEXT |  |  | date (text) |
| `terms` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `haddrShip` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `haddrBill` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `amtTotal` | REAL |  |  | amount (currency units in this export) |
| `hproduct` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `qtyProd` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dPriceProd` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `fEstimate` | INTEGER |  |  | boolean flag |
| `fTax` | INTEGER |  |  | boolean flag |
| `dRateTax` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `amtTax` | REAL |  |  | amount (currency units in this export) |
| `mPurchOrder` | TEXT |  |  | memo / free text |
| `shippref` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `amtTotalUser` | REAL |  |  | amount (currency units in this export) |
| `hproj` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `lHtrnReimburse` | INTEGER |  |  | long handle (foreign key, Money-internal) |
| `hivty` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `fTmiTrn` | INTEGER |  |  | boolean flag |
| `htmi` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `fInheritAddr` | INTEGER |  |  | boolean flag |

## `TRN_OL`

Online-transaction tracking (unused).

*Rows: 0 · Columns: 14*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `htrn` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) → `TRN` |
| `cpmtsOL` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dtDueToBiller` | TEXT |  |  | date (text) |
| `dtSentByOLP` | TEXT |  |  | date (text) |
| `mProvId` | TEXT |  |  | memo / free text |
| `mApayModelId` | TEXT |  |  | memo / free text |
| `mClientId` | TEXT |  |  | memo / free text |
| `mEbppModelId` | TEXT |  |  | memo / free text |
| `mEbppFitid` | TEXT |  |  | memo / free text |
| `mEbppImageURL` | TEXT |  |  | memo / free text |
| `dtModelStart` | TEXT |  |  | date (text) |
| `dtModelEnd` | TEXT |  |  | date (text) |
| `mEbppPmtId` | TEXT |  |  | memo / free text |
| `fCannotSend` | INTEGER |  |  | boolean flag |

## `TRN_SPLIT`

Transaction splits (unused).

*Rows: 0 · Columns: 3*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `htrn` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) → `TRN` |
| `htrnParent` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `iSplit` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |

## `TRN_XFER`

Transfer pairs between accounts: htrnFrom -> htrnLink (each transfer is two TRN rows linked here).

*Rows: 726 · Columns: 2*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `htrnFrom` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) → `TRN` |
| `htrnLink` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `TRN` |

## `TXSRC`

Import sources/origins of transactions.

*Rows: 51 · Columns: 7*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `htxsrc` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `srct` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `lHsrc` | INTEGER |  |  | long handle (foreign key, Money-internal) |
| `txn` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `txcpy` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `txpd` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dtSerial` | TEXT |  |  | date (text) |

## `Tax Rate Custom Pool`

Custom pool: tax-rate related user columns (5 rows).

*Rows: 5 · Columns: 28*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hTax Rate Custom Pool` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `szFull` | TEXT |  |  | string / display name |
| `szAls` | TEXT |  |  | string / display name |
| `fHidden` | INTEGER |  |  | boolean flag |
| `Type` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `damtStdDed` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `damtLow1` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `damtLow2` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `damtLow3` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `damtLow4` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `damtLow5` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `damtHigh1` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `damtHigh2` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `damtHigh3` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `damtHigh4` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dRate1` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dRate2` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dRate3` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dRate4` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dRate5` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dRateCapGains` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dRateCapGainsMT` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `damtStdEx` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `damtDedBlind` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `damtDedOver65` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `damtThreshDed` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `damtThreshExemp` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `damtMaxCapLoss` | REAL |  |  | *uninterpreted* (no Money convention matched; kept as-is) |

## `VIEW`

Saved report/view definitions created inside Money.

*Rows: 911 · Columns: 11*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hview` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) → `VIEW` |
| `so` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `grfflt` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `hcli` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `hitmPool` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `szFull` | TEXT |  |  | string / display name |
| `vart` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `rgbVar` | BLOB |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `cfc` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `rgbEx` | BLOB |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `dtSerial` | TEXT |  |  | date (text) |

## `Worksheet Custom Pool`

Custom pool: worksheet columns (empty).

*Rows: 0 · Columns: 6*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hWorksheet Custom Pool` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `szFull` | TEXT |  |  | string / display name |
| `szAls` | TEXT |  |  | string / display name |
| `fHidden` | INTEGER |  |  | boolean flag |
| `Type` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `rgbPrivate` | BLOB |  |  | *uninterpreted* (no Money convention matched; kept as-is) |

## `XACCT`

Account extensions (1:1 with ACCT): transaction counters and last-transaction handle. NOTE: amtBalance is mostly a Jet null-sentinel; compute balances from TRN instead.

*Rows: 67 · Columns: 7*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hacct` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) → `ACCT` |
| `ctrnUnprinted` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `ctrnUnsent` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |
| `amtBalance` | REAL |  |  | amount (currency units in this export) |
| `szIdMost` | TEXT |  |  | string / display name |
| `htrnIdLast` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `TRN` |
| `cstmt` | INTEGER |  |  | *uninterpreted* (no Money convention matched; kept as-is) |

## `XMAPACCT`

Account mapping (unused).

*Rows: 0 · Columns: 7*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hxmapacct` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) |
| `hacct` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) → `ACCT` |
| `hsvc` | INTEGER |  |  | handle (foreign key to the table named by the rest of the column) |
| `szNum` | TEXT |  |  | string / display name |
| `szBankId` | TEXT |  |  | string / display name |
| `mBranchId` | TEXT |  |  | memo / free text |
| `mIntlChkSum` | TEXT |  |  | memo / free text |

## `XPAY`

Payee extensions (1:1 with PAY): per-payee balances (near zero in this file).

*Rows: 203 · Columns: 2*

| Column | SQLite type | PK | NOT NULL | Meaning |
|---|---|---|---|---|
| `hpay` | INTEGER | yes |  | handle (foreign key to the table named by the rest of the column) → `PAY` |
| `amtBal` | REAL |  |  | amount (currency units in this export) |

## Views


### `v_PREZZI_TITOLI`

View: downloaded security price history joined with SEC.


### `v_RENDCONTO_ANNUALE`

View: annual income/expense/net per year, excluding transfer legs and 'Trasf.%' rollover categories.


### `v_SALDI_CONTO`

View: per-account balances computed by summing TRN (authoritative balances; XACCT.amtBalance is a sentinel).


### `v_TITOLI`

View: securities with resolved currency and country.


### `v_TRN`

View: transactions with resolved names (account, alias, category, payee, currencies) and a computed year column.


### `v_TRN_XFER`

View: transfers between accounts with data from both sides.
