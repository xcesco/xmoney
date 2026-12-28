import com.healthmarketscience.jackcess.*;
import com.healthmarketscience.jackcess.crypt.CryptCodecProvider;

import java.io.*;
import java.lang.reflect.*;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.*;

/**
 * DumpMoney — esporta un file Microsoft Money (.mny, database Jet 4 cifrato)
 * in JSON Lines + schema JSON, per poi caricarli in SQLite (load_sqlite.py).
 *
 * Uso (modalità "sorgente" di Java 11+, senza javac):
 *   java -cp "lib/*.jar" DumpMoney.java <file.mny> <password> <outdir>
 *
 * Output in <outdir>:
 *   schema.json     — metadati: tabelle, colonne, tipi Jackcess, PK, created/updated, righe
 *   <tabella>.jsonl — una riga JSON per record (chiave = nome colonna originale Money)
 *
 * Conversione dei valori (documentata in ../README.md):
 *   null                       -> null
 *   BOOLEAN                    -> 0 / 1
 *   BYTE/INT/LONG/BIG_INT      -> numero JSON
 *   MONEY/FLOAT/DOUBLE/NUMERIC -> numero JSON (il MONEY è già in unità di valuta:
 *                                 Jackcess divide il long grezzo del file per 10.000)
 *   SHORT_DATE_TIME            -> "yyyy-MM-dd"   (sentinella anno >= 10000 -> null)
 *   EXT_DATE_TIME              -> "yyyy-MM-dd HH:mm:ss"
 *   GUID                       -> testo UUID con trattini
 *   TEXT/MEMO                   -> stringa JSON
 *   BINARY/OLE                  -> {"$hex": "<esadecimale minuscolo>"}
 */
public class DumpMoney {

    static final DateTimeFormatter DATE_F = DateTimeFormatter.ofPattern("yyyy-MM-dd");
    static final DateTimeFormatter DTIME_F = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");

    static PrintWriter schema;
    static int tableCount = 0;
    static long totalRows = 0;
    static final Set<String> warnedTypes = new HashSet<>();

    public static void main(String[] args) throws Exception {
        if (args.length < 3) {
            System.err.println("uso: DumpMoney.java <file.mny> <password> <outdir>");
            System.exit(2);
        }
        File mny = new File(args[0]);
        String password = args[1];
        File outDir = new File(args[2]);
        outDir.mkdirs();

        Database db = new DatabaseBuilder(mny)
                .setReadOnly(true)
                .setCodecProvider(new CryptCodecProvider(password))
                .open();

        System.err.println("aperto: " + mny + " (" + mny.length() + " byte)");
        findPageSize(db);

        List<String> names = new ArrayList<>(db.getTableNames());
        Collections.sort(names);

        schema = new PrintWriter(new OutputStreamWriter(
                new FileOutputStream(new File(outDir, "schema.json")), StandardCharsets.UTF_8));
        schema.println("{");
        schema.println("  \"source\": " + jstr(mny.getName()) + ",");
        schema.println("  \"bytes\": " + mny.length() + ",");
        schema.println("  \"tables\": [");

        boolean firstT = true;
        Set<String> usedFiles = new HashSet<>();
        for (String tname : names) {
            Table tb = db.getTable(tname);
            String fname = sanitize(tname, usedFiles);

            // ---- dati: prima il JSONL, così lo schema riporta quante righe sono uscite ----
            List<? extends Column> cols = tb.getColumns();
            long n = 0;
            try (PrintWriter w = new PrintWriter(new OutputStreamWriter(
                    new FileOutputStream(new File(outDir, fname + ".jsonl")), StandardCharsets.UTF_8))) {
                for (Row r : tb) {
                    w.write('{');
                    for (int i = 0; i < cols.size(); i++) {
                        Column c = cols.get(i);
                        if (i > 0) w.write(',');
                        w.write(jstr(c.getName()));
                        w.write(':');
                        w.write(jsonValue(c, r.get(c.getName())));
                    }
                    w.write('}');
                    w.write('\n');
                    n++;
                }
            }
            totalRows += n;
            tableCount++;
            System.err.printf("  %-42s %6d righe -> %s.jsonl%n", tname, n, fname);

            // ---- intestazione tabella nello schema ----
            if (!firstT) schema.println("    ,");
            firstT = false;
            schema.println("    {");
            schema.println("      \"name\": " + jstr(tname) + ",");
            schema.println("      \"file\": " + jstr(fname) + ",");
            schema.println("      \"system\": " + tb.isSystem() + ",");
            schema.println("      \"hidden\": " + tb.isHidden() + ",");
            schema.println("      \"rowCount\": " + tb.getRowCount() + ",");
            schema.println("      \"exported\": " + n + ",");
            schema.println("      \"created\": " + jstrOrNull(iso(tb.getCreatedDate())) + ",");
            schema.println("      \"updated\": " + jstrOrNull(iso(tb.getUpdatedDate())) + ",");

            List<String> pk = new ArrayList<>();
            try {
                Index idx = tb.getPrimaryKeyIndex();
                if (idx != null) for (Index.Column ic : idx.getColumns()) pk.add(ic.getName());
            } catch (Exception e) { /* nessuna PK */ }
            schema.print("      \"primaryKey\": [");
            for (int i = 0; i < pk.size(); i++) { if (i > 0) schema.print(", "); schema.print(jstr(pk.get(i))); }
            schema.println("],");

            schema.println("      \"columns\": [");
            for (int i = 0; i < cols.size(); i++) {
                Column c = cols.get(i);
                schema.print("        {\"name\": " + jstr(c.getName())
                        + ", \"type\": " + jstr(c.getType().name())
                        + ", \"sqlType\": " + c.getSQLType()
                        + ", \"varLen\": " + c.isVariableLength()
                        + ", \"length\": " + c.getLength()
                        + ", \"precision\": " + c.getPrecision()
                        + ", \"scale\": " + c.getScale()
                        + ", \"autoNumber\": " + c.isAutoNumber()
                        + ", \"calculated\": " + c.isCalculated()
                        + ", \"appendOnly\": " + c.isAppendOnly()
                        + ", \"hyperlink\": " + c.isHyperlink() + "}");
                if (i < cols.size() - 1) schema.println(","); else schema.println();
            }
            schema.println("      ]");
            schema.println("    }");
        }

        schema.println("  ]");
        schema.println("}");
        schema.close();

        System.err.println("tabelle: " + tableCount + "  righe totali: " + totalRows);
        db.close();
    }

    // ------------------------------------------------------------------
    // conversione valore -> JSON
    // ------------------------------------------------------------------
    static String jsonValue(Column c, Object v) {
        if (v == null) return "null";
        DataType t = c.getType();
        try {
            switch (t) {
                case BOOLEAN:
                    return Boolean.TRUE.equals(v) ? "1" : "0";
                case BYTE:
                case INT:
                case LONG:
                    return String.valueOf(((Number) v).longValue());
                case BIG_INT:
                    return ((BigInteger) v).toString();
                case MONEY:
                case NUMERIC:
                    return ((BigDecimal) v).toPlainString();
                case FLOAT:
                case DOUBLE:
                    return num(((Number) v).doubleValue());
                case SHORT_DATE_TIME: {
                    String s = fmtDate(v);
                    return s == null ? "null" : jstr(s);
                }
                case EXT_DATE_TIME: {
                    String s = fmtDateTime(v);
                    return s == null ? "null" : jstr(s);
                }
                case GUID: {
                    String s = guidText(v);
                    return s == null ? "null" : jstr(s);
                }
                case TEXT:
                case MEMO:
                    return jstr(String.valueOf(v));
                case BINARY:
                case OLE:
                    if (v instanceof byte[]) return "{\"$hex\":\"" + hex((byte[]) v) + "\"}";
                    return jstr(String.valueOf(v));
                default: {
                    String key = t.name();
                    if (warnedTypes.add(key))
                        System.err.println("  [!] tipo non gestito: " + key + " (colonna " + c.getName()
                                + " di " + c.getTable().getName() + ") -> toString()");
                    return jstr(String.valueOf(v));
                }
            }
        } catch (Exception e) {
            String key = t.name() + ":" + e.getClass().getSimpleName();
            if (warnedTypes.add(key))
                System.err.println("  [!] " + t + " su " + c.getName() + ": " + e);
            return jstr(String.valueOf(v));
        }
    }

    static String fmtDate(Object v) {
        if (v instanceof LocalDateTime) {
            LocalDateTime dt = (LocalDateTime) v;
            return dt.getYear() >= 10000 ? null : dt.format(DATE_F);
        }
        if (v instanceof java.sql.Timestamp) {
            java.sql.Timestamp ts = (java.sql.Timestamp) v;
            return ts.getYear() + 1900 >= 10000 ? null : ts.toLocalDateTime().format(DATE_F);
        }
        return String.valueOf(v);
    }

    static String fmtDateTime(Object v) {
        if (v instanceof LocalDateTime) return ((LocalDateTime) v).format(DTIME_F);
        if (v instanceof java.sql.Timestamp) return ((java.sql.Timestamp) v).toLocalDateTime().format(DTIME_F);
        return String.valueOf(v);
    }

    static String guidText(Object v) {
        if (v instanceof byte[]) {
            String h = hex((byte[]) v).toUpperCase(Locale.ROOT);
            return h.substring(0, 8) + "-" + h.substring(8, 12) + "-" + h.substring(12, 16) + "-"
                    + h.substring(16, 20) + "-" + h.substring(20);
        }
        String s = String.valueOf(v);
        if (s.startsWith("{") && s.endsWith("}")) s = s.substring(1, s.length() - 1);
        return s;
    }

    static String num(double d) {
        if (d == Math.rint(d) && !Double.isInfinite(d) && Math.abs(d) < 9.2e18)
            return String.valueOf((long) d);
        return Double.toString(d);
    }

    static String hex(byte[] b) {
        StringBuilder s = new StringBuilder(b.length * 2);
        for (byte x : b) s.append(Character.forDigit((x >> 4) & 0xF, 16)).append(Character.forDigit(x & 0xF, 16));
        return s.toString();
    }

    static String iso(LocalDateTime dt) {
        return dt == null ? null : dt.format(DTIME_F);
    }

    // ------------------------------------------------------------------
    // JSON: stringhe e nomi file
    // ------------------------------------------------------------------
    static String jstr(String s) {
        if (s == null) return "null";
        StringBuilder b = new StringBuilder(s.length() + 2);
        b.append('"');
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            switch (ch) {
                case '"': b.append("\\\""); break;
                case '\\': b.append("\\\\"); break;
                case '\n': b.append("\\n"); break;
                case '\r': b.append("\\r"); break;
                case '\t': b.append("\\t"); break;
                default:
                    if (ch < 0x20) b.append(String.format("\\u%04x", (int) ch));
                    else b.append(ch);
            }
        }
        return b.append('"').toString();
    }

    static String jstrOrNull(String s) {
        return s == null ? "null" : jstr(s);
    }

    static String sanitize(String name, Set<String> used) {
        String s = name.replaceAll("[^A-Za-z0-9_]", "_");
        if (s.isEmpty()) s = "T_" + Math.abs(name.hashCode());
        String base = s;
        int k = 2;
        while (!used.add(s)) s = base + "_" + k++;
        return s;
    }

    // ------------------------------------------------------------------
    // dimensione pagina Jet (riflessione): per la documentazione
    // ------------------------------------------------------------------
    static void findPageSize(Object db) {
        try {
            Object channel = null;
            Class<?> c = db.getClass();
            while (c != null && channel == null) {
                for (Field f : c.getDeclaredFields()) {
                    if (f.getName().equals("_pageChannel")) { f.setAccessible(true); channel = f.get(db); }
                }
                c = c.getSuperclass();
            }
            if (channel == null) { System.err.println("pageChannel non trovato"); return; }
            c = channel.getClass();
            while (c != null) {
                for (Field f : c.getDeclaredFields()) {
                    String n = f.getName().toLowerCase(Locale.ROOT);
                    if ((n.contains("pagesize") || n.contains("size"))
                            && (f.getType() == int.class || f.getType() == Integer.class)) {
                        f.setAccessible(true);
                        System.err.println("pageSize (" + c.getSimpleName() + "." + f.getName() + ") = " + f.get(channel));
                    }
                }
                c = c.getSuperclass();
            }
        } catch (Exception e) {
            System.err.println("pageSize: " + e);
        }
    }
}