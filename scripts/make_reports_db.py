#!/usr/bin/env python3
"""Create the synthetic REPORTS fixture (issue #19, wave 3 keystone).

Same miniature Microsoft-Money-like schema and naming conventions as
``make_test_db.py`` (the Task 004 fixture), but a dataset built for the
reporting acceptance: a monthly fold that reconciles with the annual
report, dated FX rates (a superseded rate, a future guard, the fixed
pre-euro lira rate), a closed account whose ``amtOpen`` opening balance
is deliberately never imported, a transfer pair, an undated sentinel,
a security transaction with a commission and a currency (TEST) that has
no rate at all — so the converted totals must flag themselves
incomplete.

Every figure the Rust integration tests pin is derived in the comments
below; regenerate with ``python3 -I scripts/make_reports_db.py``.

Usage: python3 -I scripts/make_reports_db.py [output.sqlite]
"""
import sqlite3
import sys
import os

OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
    os.path.dirname(__file__), "..", "tests", "fixtures", "money_reports.sqlite"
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
    at        INTEGER,
    hfi       INTEGER,
    -- Issue #21 columns (the ETL's account select reads them
    -- unconditionally): `mNum` the customer reference and `amtLimit`
    -- the account limit — present, with values on two rows so the
    -- ETL re-sync policy is exercised here too.
    mNum      TEXT,
    amtLimit  REAL
);

CREATE TABLE CAT (
    hcat        INTEGER PRIMARY KEY,
    szFull      TEXT,
    hcatParent  INTEGER,
    nLevel      INTEGER,
    fTax        INTEGER,
    hct         INTEGER
);

CREATE TABLE CT (
    hct    INTEGER PRIMARY KEY,
    szFull TEXT,
    ctid   INTEGER
);

CREATE TABLE PAY (
    hpay     INTEGER PRIMARY KEY,
    szFull   TEXT,
    fHidden  INTEGER
);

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
    hcls1       INTEGER,
    hcls2       INTEGER
);

CREATE TABLE TRN_XFER (
    htrnFrom INTEGER,
    htrnLink INTEGER
);

CREATE TABLE SEC (
    hsec       INTEGER PRIMARY KEY,
    szFull     TEXT,
    szSymbol   TEXT,
    hcrnc      INTEGER,
    hcntry     INTEGER,
    fWatch     INTEGER,
    dtMaturity TEXT,
    dIntRate   REAL
);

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
CREATE INDEX idx_TRN_hacct ON TRN (hacct);
CREATE INDEX idx_TRN_dt    ON TRN (dt);
CREATE INDEX idx_TRN_hpay  ON TRN (hpay);
CREATE INDEX idx_TRN_XFER_from ON TRN_XFER (htrnFrom);
CREATE INDEX idx_TRN_XFER_to   ON TRN_XFER (htrnLink);

-- The three Money views (verbatim definitions from the real export,
-- as in make_test_db.py): the ETL reconciles against the last two.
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

-- Currencies: EUR (the base), USD (a dated-rate foreign currency),
-- ITL (the fixed pre-euro rate) and TEST (NO rate at all — the
-- incomplete-totals case).
INSERT INTO CRNC VALUES (43, 'EUR', 'Euro', '€');
INSERT INTO CRNC VALUES (51, 'USD', 'Dollar', '$');
INSERT INTO CRNC VALUES (24, 'ITL', 'Lira italiana', 'L.');
INSERT INTO CRNC VALUES (999, 'TEST', 'Test currency', 'T');

INSERT INTO FI VALUES (10, 'Banca di Test');

-- Accounts: 1 EUR (bank, institution), 2 USD, 3 ITL **closed** with an
-- opening balance of −90000.0 — the legacy `amtOpen` the ETL never
-- imports (the opening is implicit in the TRN replay: the position
-- report must show −97000.00, the ledger sum, not −187000.00), 4 TEST
-- (at 63 → the honest `other` fallback).
INSERT INTO ACCT VALUES (1, 'Conto EUR', 'CONTO EUR', 43, 0, NULL, NULL, NULL, NULL, 0, 10, 'CLI-R001', NULL);
INSERT INTO ACCT VALUES (2, 'Conto USD', 'CONTO USD', 51, 0, NULL, NULL, NULL, NULL, 0, NULL, NULL, 2000.0);
INSERT INTO ACCT VALUES (3, 'Conto ITL chiuso', 'CONTO ITL', 24, 1, '1999-01-01', -90000.0, NULL, NULL, 0, NULL, NULL, NULL);
INSERT INTO ACCT VALUES (4, 'Conto TEST', 'CONTO TEST', 999, 0, NULL, NULL, NULL, NULL, 63, NULL, NULL, NULL);

-- Categories: the Alimentari subtree (group «Spese», hct 1),
-- Stipendio (tax = 1, group «Redditi», hct 2) and «Trasf. Interni»
-- (no group — the transfer category of the pair below).
INSERT INTO CAT VALUES (10, 'Alimentari', NULL, 0, 0, 1);
INSERT INTO CAT VALUES (11, 'Supermercato', 10, 1, 0, 1);
INSERT INTO CAT VALUES (12, 'Stipendio', NULL, 0, 1, 2);
INSERT INTO CAT VALUES (13, 'Trasf. Interni', NULL, 0, 0, NULL);

INSERT INTO CT VALUES (1, 'Spese', 1);
INSERT INTO CT VALUES (2, 'Redditi', 2);

INSERT INTO PAY VALUES (100, 'Supermercati', 0);
INSERT INTO PAY VALUES (101, 'Datore', 0);

INSERT INTO SIC VALUES (5411, 10);

-- The one security the fixture holds (100 units at 10.00 + 4.90 of
-- commission = the −1004.90 transaction 2012).
INSERT INTO SEC VALUES (200, 'Indice Report', '$RPT:IDX', 43, NULL, 0, NULL, 0.0);

INSERT INTO SOQ VALUES (1, 200, 1, 100.0, '2026-03-01', 1);
INSERT INTO SP VALUES (1, 200, '2026-03-01', 1, 10.0, NULL, 0);
INSERT INTO TRN_INV VALUES (2012, 10.0, 100.0, 4.90, 0, 1, NULL, NULL);

-- Dated FX rates (the acceptance's "dated rates appropriate to each
-- flow or valuation; never assume parity or use future quotes"):
--   * EUR→USD 1.25 from 2025-06-01 — SUPERSEDED: every fixture flow
--     that uses USD is dated 2026+, so the 2.00 rate below is the one
--     that applies (a fold that picks "any" rate would diverge);
--   * EUR→USD 2.00 from 2026-01-01 — the rate of every 2026 flow;
--   * EUR→USD 0.50 from 2026-06-01 — the FUTURE GUARD: no fixture
--     date reaches it, so it must never be used;
--   * EUR→ITL 1000.0 from 2001-01-10 — the fixed pre-euro rate (the
--     real export's shape): −97000 ITL → −97.00 EUR.
INSERT INTO CRNC_EXCHG VALUES (43, 51, 1.25, '2025-06-01', 0);
INSERT INTO CRNC_EXCHG VALUES (43, 51, 2.0, '2026-01-01', 0);
INSERT INTO CRNC_EXCHG VALUES (43, 51, 0.5, '2026-06-01', 0);
INSERT INTO CRNC_EXCHG VALUES (43, 24, 1000.0, '2001-01-10', 0);

-- The 13 transactions. Every shape the reporting acceptance names:
--   2000/2003/2004  salary income (+2000.00 each, EUR account 1);
--   2001            Alimentari expense (−80.00);
--   2002            Supermercato expense (−120.50 — a child category,
--                   never double-counted against its parent);
--   2005/2006       USD flows (−100.00 / −50.00, account 2): at the
--                   2.00 rate → −50.00 / −25.00 EUR when converted;
--   2007            the closed ITL account's −97000.00 (2001) →
--                   −97.00 EUR at the fixed rate; amtUser −97.0
--                   mirrors the real export's foreign-currency entry;
--   2008            TEST (−10.00): no rate → the base totals go
--                   incomplete (but the row still counts in the
--                   operations and the unconverted subtotals);
--   2009/2010       the transfer PAIR (−500.00 EUR / +500.00 USD,
--                   «Trasf. Interni», linked by TRN_XFER): out of the
--                   fold by default, in it with include_transfers;
--   2011            the UNDATED sentinel (0.00): counted by the
--                   undated counter, never grouped nor windowed;
--   2012            the security transaction (−1004.90 = 100 × 10.00
--                   + 4.90 commission): investment principal and fees
--                   in one row — out with include_investments = false.
--
-- Annual expectations (v_RENDCONTO_ANNUALE parity — the same
-- exclusions): 2025 {4 ops, income 4000.00, expenses −200.50, net
-- 3799.50}; 2026 {5, 2000.00, −1164.90, 835.10}; 2001 {1, 0.00,
-- −97000.00, −97000.00}.
--
-- Monthly fold (unconverted): 2025-11 {2000, −80, 1920, 2}; 2025-12
-- {2000, −120.50, 1879.50, 2}; 2026-01 {2000, −110, 1890, 3};
-- 2026-02 {0, −50, −50, 1}; 2026-03 {0, −1004.90, −1004.90, 1};
-- 2001-06 {0, −97000, −97000, 1}; undated 1; transfers 2; Σ months =
-- Σ annual years exactly (6000 / −98365.40 / −92365.40 / 10 ops).
--
-- Base-EUR conversion: income 6000.00, expenses −1377.40 (−80 −120.50
-- −1004.90 −50 −25 −97 + 0), net 4622.60, 10 operations, incomplete
-- (TEST). Per-currency subtotals (unconverted): EUR {6000, −1205.40,
-- 4794.60, 6}, USD {0, −150, −150, 2}, ITL {0, −97000, −97000, 1},
-- TEST {0, −10, −10, 1}.
INSERT INTO TRN (htrn, hacct, hcat, hpay, hsec, dt, amt, amtVat, mMemo, fFlag, lHcrncUser, amtUser, frq, hcls1, hcls2) VALUES
    (2000, 1, 12, 101, NULL, '2025-11-05', 2000.00, NULL, 'stipendio report', 0, 43, 2000.00, -1, -1, NULL),
    (2001, 1, 10, 100, NULL, '2025-11-20', -80.00, NULL, 'spesa alimentari', 0, 43, -80.00, -1, -1, NULL),
    (2002, 1, 11, 100, NULL, '2025-12-15', -120.50, NULL, 'spesa supermercato', 0, 43, -120.50, -1, -1, NULL),
    (2003, 1, 12, 101, NULL, '2025-12-31', 2000.00, NULL, 'stipendio report', 0, 43, 2000.00, -1, -1, NULL),
    (2004, 1, 12, 101, NULL, '2026-01-01', 2000.00, NULL, 'stipendio report', 0, 43, 2000.00, -1, -1, NULL),
    (2005, 2, NULL, NULL, NULL, '2026-01-15', -100.00, NULL, 'spesa in dollari', 0, 51, -100.00, -1, -1, NULL),
    (2006, 2, NULL, NULL, NULL, '2026-02-15', -50.00, NULL, 'spesa in dollari', 0, 51, -50.00, -1, -1, NULL),
    (2007, 3, NULL, NULL, NULL, '2001-06-01', -97000.00, NULL, 'spesa in lire', 0, 43, -97.0, -1, -1, NULL),
    (2008, 4, NULL, NULL, NULL, '2026-01-10', -10.00, NULL, 'spesa senza cambio', 0, 999, -10.00, -1, -1, NULL),
    (2009, 1, 13, NULL, NULL, '2026-02-05', -500.00, NULL, 'trasferimento', 0, 43, -500.00, -1, -1, NULL),
    (2010, 2, 13, NULL, NULL, '2026-02-06', 500.00, NULL, 'trasferimento', 0, 51, 500.00, -1, -1, NULL),
    (2011, 1, NULL, NULL, NULL, NULL, 0.00, NULL, NULL, 0, 43, 0.0, -1, -1, NULL),
    (2012, 1, NULL, NULL, 200, '2026-03-01', -1004.90, NULL, 'acquisto indice', 0, 43, -1004.90, -1, -1, NULL);

INSERT INTO TRN_XFER VALUES (2009, 2010);

INSERT INTO BGT VALUES (1, 'Budget report', '2026-01-01', '2026-12-31');
INSERT INTO BGT_ITM VALUES (10, 1, 10, 'Cibo', 100.0, 0.0);
"""


def main() -> None:
    out = os.path.normpath(OUT)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    if os.path.exists(out):
        os.remove(out)
    con = sqlite3.connect(out)
    con.executescript(DDL)
    con.commit()
    # sanity checks — the same contract the Rust tests pin
    tables = [r[0] for r in con.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    )]
    n_trn = con.execute("SELECT COUNT(*) FROM TRN").fetchone()[0]
    annual = con.execute(
        "SELECT anno, n_operazioni, uscite, entrate, netto FROM v_RENDCONTO_ANNUALE ORDER BY anno"
    ).fetchall()
    integrity = con.execute("PRAGMA integrity_check").fetchone()[0]
    con.close()
    assert n_trn == 13, n_trn
    assert annual == [
        ("2001", 1, -97000.0, 0.0, -97000.0),
        ("2025", 4, -200.5, 4000.0, 3799.5),
        ("2026", 5, -1164.9, 2000.0, 835.1),
    ], annual
    assert integrity == "ok", integrity
    print(f"wrote {out}")
    print(f"tables ({len(tables)}): {', '.join(tables)}")
    print(f"TRN rows: {n_trn}, annual: {annual}, integrity: {integrity}")


if __name__ == "__main__":
    main()