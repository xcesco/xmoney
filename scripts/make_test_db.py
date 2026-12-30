#!/usr/bin/env python3
"""Create the synthetic test database used by the Rust test suites.

No personal data: a miniature Microsoft-Money-like schema with the same
naming conventions (``h<Table>`` handle columns, ``sz*`` strings, ``f*``
booleans, ``amt*``/``d*`` numerics) plus deliberately awkward identifiers
(spaces, double quotes, SQL-injection bait) so the persistence and API
layers are exercised on edge cases.

Usage: python3 -I scripts/make_test_db.py [output.sqlite]
"""
import sqlite3
import sys
import os

OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
    os.path.dirname(__file__), "..", "tests", "fixtures", "money_test.sqlite"
)

DDL = """
PRAGMA journal_mode = delete;

CREATE TABLE CRNC (
    hcrnc     INTEGER PRIMARY KEY,
    szIsoCode TEXT,
    szName    TEXT,
    szSymbol  TEXT
);

CREATE TABLE FI (
    hfi    INTEGER PRIMARY KEY,
    szFull TEXT
);

CREATE TABLE ACCT (
    hacct     INTEGER PRIMARY KEY,
    szFull    TEXT,
    szAls     TEXT,
    hcrnc     INTEGER,
    fClosed   INTEGER,
    dtOpen    TEXT,
    amtOpen   REAL,
    dtEndRec  TEXT,
    amtEndRec REAL,
    -- Task 006 columns (present in the real export, degenerate there):
    -- `at` is the Money account-type enum (real export: 63x0, 1x2, 3x5),
    -- `hfi` the financial-institution handle (NULL on 7 real rows).
    at        INTEGER,
    hfi       INTEGER,
    -- Issue #21 columns (present in the real export): `mNum` the
    -- customer reference (real DB: 4/67 filled) and `amtLimit` the
    -- account limit (real DB: 0/67 — all NULL, the honest «—»).
    -- The .mny fixture keeps both NULL (frozen contract); only the
    -- sqlite mirror carries values, so the ETL/API tests see the
    -- present-vs-missing split while the import tests see NULLs.
    mNum      TEXT,
    amtLimit  REAL
);

CREATE TABLE CAT (
    hcat        INTEGER PRIMARY KEY,
    szFull      TEXT,
    hcatParent  INTEGER,
    nLevel      INTEGER,
    fTax        INTEGER,
    -- Issue #28 column (present in the real export): the category-group
    -- handle (`CT.hct`); NULL = unassigned. The real export's CAT.hct is
    -- constant 0 over all 346 rows (a single degenerate «Categoria»
    -- group); the fixture exercises the interesting shapes instead.
    hct         INTEGER
);

-- Category groups (issue #28): the reduced mirror of the real export's
-- CT (hct/szFull/fldTrn/szFullAlt/ctid/dtSerial — the extra columns are
-- constant/unused there). The ETL imports it into `category_groups`.
-- Issue #30: the same table doubles as the CLASSIFICATION dimensions
-- when `hct <> 0`; `ctid` is the newer-schema column that fixes the
-- positional slot (1 = Classificazione 1, 2 = Classificazione 2) the
-- `TRN.hcls1`/`hcls2` assignment columns reference.
CREATE TABLE CT (
    hct    INTEGER PRIMARY KEY,
    szFull TEXT,
    ctid   INTEGER
);

CREATE TABLE PAY (
    hpay     INTEGER PRIMARY KEY,
    szFull   TEXT,
    -- Task 008 column (present in the real export): Money's
    -- hide-from-pick-list flag (real export: 0x95 / 1x108).
    fHidden  INTEGER
);

-- SIC → category mapping (Task 008): every `hcat` resolves in CAT,
-- exactly like the real export (127 rows, 0 dangling).
CREATE TABLE SIC (
    sic   INTEGER PRIMARY KEY,
    hcat  INTEGER
);

CREATE TABLE TRN (
    htrn        INTEGER PRIMARY KEY,
    hacct       INTEGER,
    hcat        INTEGER,
    hpay        INTEGER,
    hsec        INTEGER,
    dt          TEXT,
    amt         REAL,
    amtVat      REAL,
    mMemo       TEXT,
    fFlag       INTEGER,
    lHcrncUser  INTEGER,
    amtUser     REAL,
    frq         INTEGER,
    -- Issue #30 columns: the classification assignment handles
    -- (Classificazione 1/2). `-1` and NULL both mean "none"; the
    -- handle names a CAT row whose `hct <> 0` (a classification item).
    hcls1       INTEGER,
    hcls2       INTEGER
);

CREATE TABLE TRN_XFER (
    htrnFrom INTEGER,
    htrnLink INTEGER
);

CREATE TABLE SEC (
    hsec     INTEGER PRIMARY KEY,
    szFull   TEXT,
    szSymbol TEXT,
    hcrnc    INTEGER,
    hcntry   INTEGER,
    -- Task 012 columns (present in the real export): Money's watchlist
    -- flag, the bond maturity and the coupon rate.
    fWatch     INTEGER,
    dtMaturity TEXT,
    dIntRate   REAL
);

-- Task 012 tables (all present in the real export):
--   SOQ       the positions (a quantity per security; `hacct` NULL =
--             a position not tied to an account — real rows 2/4),
--   SP        the price observations (provider `src`, closing flag),
--   TRN_INV   the per-transaction investment details (price, quantity,
--             commission, lot),
--   CRNC_EXCHG the fixed pre-euro exchange rates (no handle: the
--             (from, to, date) triple is the key).
CREATE TABLE SOQ (
    hsoq     INTEGER PRIMARY KEY,
    hsec     INTEGER,
    hacct    INTEGER,
    dQty     REAL,
    dtSerial TEXT,
    fUpdated INTEGER
);

CREATE TABLE SP (
    hsp       INTEGER PRIMARY KEY,
    hsec      INTEGER,
    dt        TEXT,
    src       INTEGER,
    dPrice    REAL,
    vol       INTEGER,
    fClosing  INTEGER
);

CREATE TABLE TRN_INV (
    htrn       INTEGER,
    dPrice     REAL,
    qty        REAL,
    amtCmn     REAL,
    fFract     INTEGER,
    lott       INTEGER,
    amtCmnUser REAL,
    amtInt     REAL
);

CREATE TABLE CRNC_EXCHG (
    hcrncFrom INTEGER,
    hcrncTo   INTEGER,
    rate      REAL,
    dt        TEXT,
    fReversed INTEGER
);

CREATE TABLE BGT (
    hbgt    INTEGER PRIMARY KEY,
    szFull  TEXT,
    dtStart TEXT,
    dtEnd   TEXT
);

CREATE TABLE BGT_ITM (
    hbgtitm        INTEGER PRIMARY KEY,
    hbgt           INTEGER,
    hcat           INTEGER,
    szFull         TEXT,
    amtMonthly     REAL,
    amtOccasional  REAL
);

CREATE INDEX idx_BGT_ITM_hbgt ON BGT_ITM (hbgt);

-- Awkward identifier: spaces + a double quote + injection bait values.
CREATE TABLE "Odd""Name" (
    hid   INTEGER PRIMARY KEY,
    val   TEXT,
    mData BLOB
);

-- Money-style custom pool name (spaces).
CREATE TABLE "Report Custom Pool" (
    hitem  INTEGER,
    szName TEXT
);

CREATE INDEX idx_TRN_hacct ON TRN (hacct);
CREATE INDEX idx_TRN_dt    ON TRN (dt);
CREATE INDEX idx_TRN_hpay  ON TRN (hpay);
CREATE INDEX idx_TRN_XFER_from ON TRN_XFER (htrnFrom);
CREATE INDEX idx_TRN_XFER_to   ON TRN_XFER (htrnLink);

CREATE VIEW v_TRN AS
SELECT t.htrn        AS htrn,
       t.dt          AS dt,
       t.amt         AS amt,
       a.szAls       AS conto,
       c.szFull      AS categoria,
       p.szFull      AS contatore,
       substr(t.dt, 1, 4) AS anno
FROM TRN t
LEFT JOIN ACCT a ON a.hacct = t.hacct
LEFT JOIN CAT  c ON c.hcat  = t.hcat
LEFT JOIN PAY  p ON p.hpay  = t.hpay;

-- The two Money report views the ETL (Task 004) reconciles against —
-- verbatim definitions from the real export.
CREATE VIEW v_SALDI_CONTO AS
SELECT a.hacct,
       a.szFull        AS conto,
       a.szAls         AS alias,
       a.fClosed       AS chiuso,
       cr.szIsoCode    AS valuta,
       a.dtOpen        AS apertura,
       a.amtOpen       AS saldo_apertura,
       a.dtEndRec      AS data_chiusura,
       a.amtEndRec     AS saldo_chiusura,
       COUNT(t.htrn)   AS n_trn,
       COALESCE(SUM(t.amt), 0) AS saldo_calcolato,
       MAX(t.dt)       AS ultima_operazione
FROM ACCT a
LEFT JOIN CRNC cr ON cr.hcrnc = a.hcrnc
LEFT JOIN TRN t   ON t.hacct  = a.hacct
GROUP BY a.hacct;

CREATE VIEW v_RENDCONTO_ANNUALE AS
SELECT substr(t.dt, 1, 4) AS anno,
       COUNT(*)           AS n_operazioni,
       ROUND(SUM(CASE WHEN t.amt < 0 THEN t.amt ELSE 0 END), 2) AS uscite,
       ROUND(SUM(CASE WHEN t.amt > 0 THEN t.amt ELSE 0 END), 2) AS entrate,
       ROUND(SUM(t.amt), 2) AS netto
FROM TRN t
LEFT JOIN CAT c ON c.hcat = t.hcat
WHERE t.dt IS NOT NULL
  AND t.htrn NOT IN (SELECT htrnFrom FROM TRN_XFER)
  AND t.htrn NOT IN (SELECT htrnLink FROM TRN_XFER)
  AND (c.szFull IS NULL OR c.szFull NOT LIKE 'Trasf.%')
GROUP BY substr(t.dt, 1, 4);

INSERT INTO CRNC VALUES (24, 'ITL', 'Lira italiana', 'L.');
INSERT INTO CRNC VALUES (43, 'EUR', 'Euro', '€');
INSERT INTO CRNC VALUES (999, 'TEST', 'Test currency', 'T');

INSERT INTO FI VALUES (10, 'Banca di Test');
INSERT INTO FI VALUES (11, 'Cassa Test');

-- Account 3 is closed: the closing-reconciliation fields exercise the
-- v_SALDI_CONTO columns the ETL reconciles against (its `amtOpen` is
-- the fixture's opening-balance case for issue #21).
-- The `at`/`hfi` tail exercises the Task 006 seeding: 0 → bank (with an
-- institution), 2 → cash (hfi NULL), 5 → investment (with an
-- institution), 63 → the honest `other` fallback.
-- The `mNum`/`amtLimit` tail (issue #21) exercises the
-- present-vs-missing split: account 1 carries a customer reference,
-- account 2 a credit limit, accounts 3/4 carry neither.
INSERT INTO ACCT VALUES (1, 'Test corrente', 'TEST CORRENTE', 43, 0, NULL, NULL, NULL, NULL, 0, 10, 'CLI-0042', NULL);
INSERT INTO ACCT VALUES (2, 'Test risparmi', 'TEST RISPARMI', 43, 0, NULL, NULL, NULL, NULL, 2, NULL, NULL, 5000.0);
INSERT INTO ACCT VALUES (3, 'Test lire', 'TEST LIRE', 24, 1, '1999-01-01', -90000.0, '2002-12-31', -97000.0, 5, 11, NULL, NULL);
INSERT INTO ACCT VALUES (4, 'Test altro', 'TEST ALTRO', 999, 0, NULL, NULL, NULL, NULL, 63, 99, NULL, NULL);

-- Issue #28 group shapes (the acceptance's three test cases):
--   * the Alimentari subtree AND the unrelated Tempo libero subtree
--     share one group («Spese», hct 1);
--   * siblings in different groups: Ristoranti (hct 1) vs Viaggi
--     (hct NULL) — both children of Tempo libero;
--   * no double counting when a parent also has transactions:
--     Alimentari (10) and its child Supermercato (11) are both in
--     «Spese» and both carry transactions (TRN 1000/1004 on 10,
--     1003 on 11) — the group's transaction_count must be exactly 3
--     (direct members only, no subtree roll-up).
-- «Redditi» (hct 2) holds only Stipendio (TRN 1001/1005 → 2).
INSERT INTO CAT VALUES (10, 'Alimentari', NULL, 0, 0, 1);
INSERT INTO CAT VALUES (11, 'Supermercato', 10, 1, 0, 1);
INSERT INTO CAT VALUES (12, 'Stipendio', NULL, 0, 1, 2);
INSERT INTO CAT VALUES (13, 'Tempo libero', NULL, 0, 0, 1);
INSERT INTO CAT VALUES (14, 'Ristoranti', 13, 1, 0, 1);
INSERT INTO CAT VALUES (15, 'Viaggi', 13, 1, 0, NULL);

INSERT INTO CT VALUES (1, 'Spese', 1);
INSERT INTO CT VALUES (2, 'Redditi', 2);

INSERT INTO PAY VALUES (100, 'Supermercati Test', 0);
INSERT INTO PAY VALUES (101, 'Datore Test', 1);

INSERT INTO SIC VALUES (5411, 10);
INSERT INTO SIC VALUES (5812, 11);
INSERT INTO SIC VALUES (6012, 12);

-- Task 012 investment data: five securities covering the portfolio
-- acceptance shapes — a held index (bought by TRN 1004: 10 units at
-- 1.00 = 10.00, the position's cost basis), a held bond with maturity
-- and coupon, a watchlist-only entry (a quote but no position), an
-- ITL-denominated security held in the EUR account 1 (the FX
-- conversion case) and a held security with no price observation at
-- all (the missing-quote case).
INSERT INTO SEC VALUES (200, 'Test Index', '$TEST:IDX', 43, 1, 0, NULL, 0.0);
INSERT INTO SEC VALUES (201, 'Test Obbligazione', '$TEST:BOND', 43, 1, 0, '2030-12-31', 3.5);
INSERT INTO SEC VALUES (202, 'Test Watchlist', '$TEST:WATCH', 43, 1, 1, NULL, NULL);
INSERT INTO SEC VALUES (203, 'Test Titolo ITL', NULL, 24, 1, 0, NULL, NULL);
INSERT INTO SEC VALUES (204, 'Test Senza Prezzo', '$TEST:NOPE', 43, 1, 0, NULL, NULL);

-- Positions (SOQ): row 4 has a NULL account, exactly like the real
-- export's rows 2/4 (a position not tied to any account).
INSERT INTO SOQ VALUES (1, 200, 1, 10.0, '2026-04-20', 1);
INSERT INTO SOQ VALUES (2, 201, 1, 5.0, '2026-04-20', 1);
INSERT INTO SOQ VALUES (3, 203, 1, 2.0, '2026-04-20', 1);
INSERT INTO SOQ VALUES (4, 204, NULL, 3.0, '2026-04-20', 1);

-- Price observations: 200 has a stale-then-fresh pair (the valuation
-- at 2026-06-30 must pick 24.00 and never a future price), 201 only
-- an old one (the stale-quote case), 203 the ITL price, 202 a quote
-- for the watchlist-only security, 204 none at all.
INSERT INTO SP VALUES (100, 200, '2026-01-02', 1, 20.0, NULL, 0);
INSERT INTO SP VALUES (101, 200, '2026-06-15', 1, 24.0, NULL, 0);
INSERT INTO SP VALUES (102, 201, '2020-01-02', 1, 100.0, NULL, 0);
INSERT INTO SP VALUES (103, 203, '2026-06-15', 1, 1000.0, NULL, 0);
INSERT INTO SP VALUES (104, 202, '2026-06-01', 1, 50.0, NULL, 0);

-- The TRN_INV detail of TRN 1004 (the fixture's only security
-- transaction): 10 units at 1.00, no commission, lot 1 — cost basis
-- 10.00, which reconciles with the transaction's -10.00.
INSERT INTO TRN_INV VALUES (1004, 1.0, 10.0, 0.0, 0, 1, NULL, NULL);

-- The one fixed EUR→ITL rate the conversion needs (as in the real
-- export: every row leaves from EUR, dated 2001-01-10).
INSERT INTO CRNC_EXCHG VALUES (43, 24, 1936.27, '2001-01-10', 0);

-- lHcrncUser/amtUser mirror the real export: always populated; row 1003 is
-- the foreign-currency case (account in ITL, amount typed in EUR).
-- frq mirrors the real export's repetition enum (-1 = none, 3 =
-- monthly, 4 = quarterly, 5 = yearly). Rows 1001/1004 are the two
-- recurrence families the ETL backfill groups (Task 010, ADR-021).
-- hcls1/hcls2 (issue #30) exercise every assignment shape: a valid
-- handle (1000→10 dim 1, 1001→12 dim 2), the `-1`/NULL "none"
-- sentinels (1002, 1004), a dangling handle naming a NON-item category
-- (1006→15: Viaggi has hct NULL, so the assignment resolves NULL),
-- and a cross-slot assignment (1005: hcls2 names item 14, a dim-1
-- item — the ETL never enforces the slot coupling, ADR-035).
INSERT INTO TRN (htrn, hacct, hcat, hpay, hsec, dt, amt, amtVat, mMemo, fFlag, lHcrncUser, amtUser, frq, hcls1, hcls2) VALUES
    (1000, 1, 10, 100, NULL, '2026-01-05', -50.25, 11.05, 'spesa test', 0, 43, -50.25, -1, 10, NULL),
    (1001, 1, 12, 101, NULL, '2026-02-01', 1500.00, NULL, 'stipendio test', 0, 43, 1500.00, 3, NULL, 12),
    (1002, 2, NULL, NULL, NULL, '2026-03-15', 100.00, NULL, NULL, 0, 43, 100.00, -1, -1, NULL),
    (1003, 3, 11, 100, NULL, '2001-06-01', -97000.00, NULL, 'spesa in lire', 0, 43, -97.0, -1, 11, NULL),
    (1004, 1, 10, NULL, 200, '2026-04-20', -10.00, NULL, NULL, 0, 43, -10.00, 5, NULL, -1),
    (1005, 2, 12, 101, NULL, '2026-05-05', 25.50, NULL, NULL, 1, 43, 25.50, -1, NULL, 14),
    (1006, 1, NULL, NULL, NULL, NULL, 0.0, NULL, NULL, 0, 43, 0.0, -1, 15, NULL);

INSERT INTO TRN_XFER VALUES (1001, 1002);
INSERT INTO TRN_XFER VALUES (1005, 1006);

-- Budget 2 reproduces the real BGT.szFull quirk: control characters only,
-- i.e. a name Money could not render (the domain maps it to None).
INSERT INTO BGT VALUES (1, 'Budget test 2026', '2026-01-01', '2026-12-31');
INSERT INTO BGT VALUES (2, char(1) || char(2) || char(3), NULL, NULL);

INSERT INTO BGT_ITM VALUES (10, 1, 10, 'Cibo', 300.0, 0.0);
INSERT INTO BGT_ITM VALUES (11, 1, NULL, NULL, 0.0, 50.0);
INSERT INTO BGT_ITM VALUES (12, 2, 11, NULL, 100.0, 0.0);

INSERT INTO "Odd""Name" VALUES (1, '"; DROP TABLE ACCT; --', x'DEADBEEF');
INSERT INTO "Odd""Name" VALUES (2, 'injection bait', NULL);

INSERT INTO "Report Custom Pool" VALUES (1, 'Report Custom Pool');
"""


def main() -> None:
    out = os.path.normpath(OUT)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    if os.path.exists(out):
        os.remove(out)
    con = sqlite3.connect(out)
    con.executescript(DDL)
    con.commit()
    # sanity checks
    tables = [r[0] for r in con.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    )]
    n_trn = con.execute("SELECT COUNT(*) FROM TRN").fetchone()[0]
    integrity = con.execute("PRAGMA integrity_check").fetchone()[0]
    con.close()
    print(f"wrote {out}")
    print(f"tables ({len(tables)}): {', '.join(tables)}")
    print(f"TRN rows: {n_trn}, integrity: {integrity}")


if __name__ == "__main__":
    main()