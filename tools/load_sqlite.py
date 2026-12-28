#!/usr/bin/env python3
"""load_sqlite.py — carica l'export JSONL prodotto da DumpMoney.java in un database SQLite.

Uso:
    python3 -I load_sqlite.py [builddir] [dbpath]

  builddir  directory con schema.json + <tabella>.jsonl   (default: <script>/build)
  dbpath    file SQLite da creare                         (default: <script>/../papa.sqlite)

Il database rispecchia lo schema Money tabella per tabella (stessi nomi, stesse colonne);
le tipi sono mappati secondo la tabella in README.md. Viene inoltre creato:
  - gli indici sulle foreign key "handle" più usate;
  - 6 view pronte all'uso (v_TRN, v_TRN_XFER, v_SALDI_CONTO, v_RENDCONTO_ANNUALE, v_TITOLI, v_PREZZI_TITOLI);
  - build/schema_sqlite.sql con il DDL generato.
"""
import json
import os
import sqlite3
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
BUILD = sys.argv[1] if len(sys.argv) > 1 else os.path.join(SCRIPT_DIR, "build")
DBPATH = sys.argv[2] if len(sys.argv) > 2 else os.path.join(SCRIPT_DIR, "..", "papa.sqlite")

# mappatura tipo Jackcess -> tipo SQLite (vedi README.md)
TYPE_MAP = {
    "BOOLEAN": "INTEGER", "BYTE": "INTEGER", "INT": "INTEGER",
    "LONG": "INTEGER", "BIG_INT": "INTEGER",
    "MONEY": "REAL", "DOUBLE": "REAL", "FLOAT": "REAL", "NUMERIC": "REAL",
    "SHORT_DATE_TIME": "TEXT", "EXT_DATE_TIME": "TEXT",
    "TEXT": "TEXT", "MEMO": "TEXT", "GUID": "TEXT",
    "BINARY": "BLOB", "OLE": "BLOB",
}

INDEXES = [
    ("idx_TRN_hacct", "TRN", "hacct"),
    ("idx_TRN_hcat", "TRN", "hcat"),
    ("idx_TRN_hpay", "TRN", "hpay"),
    ("idx_TRN_dt", "TRN", "dt"),
    ("idx_TRN_XFER_from", "TRN_XFER", "htrnFrom"),
    ("idx_TRN_XFER_to", "TRN_XFER", "htrnLink"),
    ("idx_CAT_parent", "CAT", "hcatParent"),
    ("idx_PAY_parent", "PAY", "hpayParent"),
    ("idx_SIC_hcat", "SIC", "hcat"),
    ("idx_SP_hsec", "SP", "hsec"),
    ("idx_SOQ_hsec", "SOQ", "hsec"),
]

VIEWS = {
    # transazioni con nomi risolti (conto, categoria, contatore, valute)
    "v_TRN": """
CREATE VIEW v_TRN AS
SELECT t.htrn,
       t.dt               AS data,
       substr(t.dt, 1, 4) AS anno,
       t.amt              AS importo,
       t.amtVat           AS iva,
       t.szId             AS n_assegno,
       t.mMemo            AS memo,
       a.szFull           AS conto,
       a.szAls            AS conto_alias,
       crac.szIsoCode     AS valuta_conto,
       cat.szFull         AS categoria,
       cat.szAls          AS categoria_alias,
       p.szFull           AS contatore,
       t.amtUser          AS importo_valuta_originaria,
       cru.szIsoCode      AS valuta_originaria,
       t.fCCPmt           AS pago_carta,
       t.fDebtPlan        AS rata_debito,
       t.fRefund          AS rimborso,
       t.fReimburse       AS anticipata
FROM TRN t
LEFT JOIN ACCT   a    ON a.hacct  = t.hacct
LEFT JOIN CRNC   crac ON crac.hcrnc = a.hcrnc
LEFT JOIN CAT    cat  ON cat.hcat = t.hcat
LEFT JOIN PAY    p    ON p.hpay   = t.hpay
LEFT JOIN CRNC   cru  ON cru.hcrnc = t.lHcrncUser
""",
    # travasi tra conti con dati dei due lati
    "v_TRN_XFER": """
CREATE VIEW v_TRN_XFER AS
SELECT x.htrnFrom, x.htrnLink,
       tf.dt     AS data,
       tf.amt    AS importo,
       tf.mMemo  AS memo,
       af.szFull AS conto_da,
       a2.szFull AS conto_a
FROM TRN_XFER x
JOIN TRN tf       ON tf.htrn = x.htrnFrom
LEFT JOIN TRN tl  ON tl.htrn = x.htrnLink
LEFT JOIN ACCT af ON af.hacct = tf.hacct
LEFT JOIN ACCT a2 ON a2.hacct = tl.hacct
""",
    # saldi per conto: dati anagrafici + totale(calcolato) + ultima operazione
    "v_SALDI_CONTO": """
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
GROUP BY a.hacct
""",
    # rendiconto annuo: entrate/uscite "reali" (esclude i lati dei travasi e le
    # categorie "Trasf. ...", cioè i rollamenti annuali dei conti)
    "v_RENDCONTO_ANNUALE": """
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
GROUP BY substr(t.dt, 1, 4)
""",
    # titoli (valuta e nazione risolute)
    "v_TITOLI": """
CREATE VIEW v_TITOLI AS
SELECT s.hsec, s.szFull AS titolo, s.szSymbol AS simbolo, s.sct AS tipo,
       cr.szIsoCode AS valuta, cn.szFull AS nazione
FROM SEC s
LEFT JOIN CRNC cr ON cr.hcrnc  = s.hcrnc
LEFT JOIN CNTRY cn ON cn.hcntry = s.hcntry
""",
    # storico prezzi titoli scaricato da Money
    "v_PREZZI_TITOLI": """
CREATE VIEW v_PREZZI_TITOLI AS
SELECT s.szFull AS titolo, s.szSymbol AS simbolo,
       sp.dt AS data, sp.dPrice AS prezzo, sp.vol AS volume, sp.src AS sorgente
FROM SP sp
LEFT JOIN SEC s ON s.hsec = sp.hsec
""",
}


def q(ident):
    return '"' + ident.replace('"', '""') + '"'


def sqlite_type(t):
    return TYPE_MAP.get(t, "TEXT")


def conv(v, coltype):
    """valore JSONL -> valore SQLite"""
    if v is None:
        return None
    if isinstance(v, dict) and "$hex" in v:
        b = bytes.fromhex(v["$hex"])
        return b if coltype == "BLOB" else v["$hex"]
    if isinstance(v, bool):
        return 1 if v else 0
    if isinstance(v, int):
        return v if -(2 ** 63) <= v < 2 ** 63 else str(v)
    if isinstance(v, float):
        return v
    return str(v)


def main():
    with open(os.path.join(BUILD, "schema.json"), encoding="utf-8") as f:
        schema = json.load(f)

    if os.path.exists(DBPATH):
        os.remove(DBPATH)
    con = sqlite3.connect(DBPATH)

    ddl_lines = []
    print(f"{'tabella':<42} {'attese':>7} {'caricate':>9}  note")
    total = 0
    problems = []
    for t in schema["tables"]:
        cols = t["columns"]
        coltypes = {c["name"]: sqlite_type(c["type"]) for c in cols}
        colnames = [c["name"] for c in cols]

        # unicita della PK (se dichiarata) -> decide se metterla nel DDL;
        # il controllo avviene sotto, sulle righe lette
        pk = [p for p in t.get("primaryKey", []) if p in coltypes]
        pk_idx = [colnames.index(p) for p in pk] if pk else None
        pk_ok = True

        # lettura righe
        rows = []
        path = os.path.join(BUILD, t["file"] + ".jsonl")
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                rec = json.loads(line)
                rows.append(tuple(conv(rec.get(n), coltypes[n]) for n in colnames))

        if pk and pk_idx is not None:
            seen = set()
            for r in rows:
                key = tuple(r[i] for i in pk_idx)
                if key in seen:
                    pk_ok = False
                    break
                seen.add(key)
            if not pk_ok:
                problems.append(f"{t['name']}: PK {pk} non unica -> senza vincolo PK")

        coldefs = [f"{q(n)} {coltypes[n]}" for n in colnames]
        pkclause = ""
        if pk and pk_ok:
            pkclause = ",\n           PRIMARY KEY (" + ", ".join(q(p) for p in pk) + ")"
        create = (f"CREATE TABLE {q(t['name'])} (\n           "
                  + ",\n           ".join(coldefs) + pkclause + "\n)")
        ddl_lines.append(create + ";")
        con.execute(create)

        if rows:
            collist = ", ".join(q(n) for n in colnames)
            placeholders = ", ".join("?" * len(colnames))
            con.executemany(
                f"INSERT INTO {q(t['name'])} ({collist}) VALUES ({placeholders})", rows)

        n_db = con.execute(f"SELECT COUNT(*) FROM {q(t['name'])}").fetchone()[0]
        total += n_db
        note = ""
        if n_db != t["exported"]:
            note = f"!! attese {t['exported']}"
            problems.append(f"{t['name']}: {n_db} != {t['exported']}")
        if pk and not pk_ok:
            note = (note + " " if note else "") + "PK non unica"
        print(f"{t['name']:<42} {t['exported']:>7} {n_db:>9}  {note}")

    # indici
    for iname, tbl, col in INDEXES:
        con.execute(f"CREATE INDEX {q(iname)} ON {q(tbl)} ({q(col)})")
    ddl_lines.append("")
    for iname, tbl, col in INDEXES:
        ddl_lines.append(f"CREATE INDEX {q(iname)} ON {q(tbl)} ({q(col)});")

    # view
    ddl_lines.append("")
    for vname in sorted(VIEWS):
        con.execute(VIEWS[vname])
        ddl_lines.append(VIEWS[vname].strip() + ";")
        nv = con.execute(f"SELECT COUNT(*) FROM {q(vname)}").fetchone()[0]
        print(f"view {vname:<24} {nv:>7} righe")

    # DDL di riferimento
    with open(os.path.join(BUILD, "schema_sqlite.sql"), "w", encoding="utf-8") as f:
        f.write("\n".join(ddl_lines) + "\n")

    # --- verifiche di sanita ---
    print("\n--- verifiche ---")
    r = con.execute("SELECT COUNT(*), MIN(dt), MAX(dt), SUM(CASE WHEN dt >= '2027-01-01' THEN 1 ELSE 0 END) FROM TRN").fetchone()
    print(f"TRN: {r[0]} transazioni, dal {r[1]} al {r[2]} ({r[3]} con data >= 2027 = pianificate)")
    r = con.execute("SELECT COALESCE(SUM(amt),0) FROM TRN WHERE hacct = 3").fetchone()
    print(f"TRN saldo(conto 3 'BANCO POSTA Corrente', ITL): {r[0]:.4f}  (atteso ~4961681.0)")
    r = con.execute("SELECT COUNT(*) FROM ACCT WHERE fClosed = 0").fetchone()
    print(f"conti aperti: {r[0]} / {con.execute('SELECT COUNT(*) FROM ACCT').fetchone()[0]}")

    print("\n--- v_RENDCONTO_ANNUALE ---")
    for row in con.execute("SELECT * FROM v_RENDCONTO_ANNUALE"):
        print("  " + "  ".join(f"{x:>12}" if isinstance(x, (int, float)) else f"{x:<12}" for x in row))

    con.execute("ANALYZE")
    con.commit()
    con.close()

    size = os.path.getsize(DBPATH)
    print(f"\n{DBPATH}: {size/1024:.0f} KiB, {total} righe su {len(schema['tables'])} tabelle")
    if problems:
        print("problem: " + "; ".join(problems))
    else:
        print("nessun problema di caricamento")


if __name__ == "__main__":
    main()