import com.healthmarketscience.jackcess.*;
import com.healthmarketscience.jackcess.crypt.CryptCodecProvider;
import com.healthmarketscience.jackcess.crypt.InvalidCredentialsException;
import com.healthmarketscience.jackcess.crypt.impl.JetPasswordHandler;
import com.healthmarketscience.jackcess.impl.UnsupportedCodecException;

import java.io.*;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.*;

/**
 * MnyHelper — il lato .mny dell'import di XMoney (issue #1, ADR-026).
 *
 * <p>Quattro modalità; l'unica JSON va su <b>stdout</b> (una riga), i
 * diagnostics su stderr. Exit: 0 = ok, 3 = fallimento con {@code code},
 * 2 = uso errato. La password è la <b>prima riga di stdin</b> (mai argv,
 * mai env, mai log: ADR-026).</p>
 *
 * <pre>
 *   MnyHelper inspect &lt;file.mny&gt;           fatti del file (formato, password
 *                                          richiesta, tabelle, righe, warning)
 *   MnyHelper export  &lt;file.mny&gt; &lt;outdir&gt;  schema.json + &lt;tabella&gt;.jsonl,
 *                                          stesso formato di tools/DumpMoney.java
 *   MnyHelper make    &lt;outdir&gt;             genera i fixture sintetici
 *                                          money_test.mny (plain) e
 *                                          money_test_pw.mny (password
 *                                          "money-test") e li auto-verifica
 * </pre>
 *
 * <p>Classificazione degli errori di apertura (la Rust li mappa su
 * {@code Error::WrongPassword}/{@code CorruptFile}/{@code UnsupportedFormat}):</p>
 * <ul>
 *   <li>{@link InvalidCredentialsException} → {@code wrong_password}</li>
 *   <li>{@link UnsupportedCodecException} con motore noto → {@code unsupported_format},
 *       con motore sconosciuto (spazzatura) → {@code corrupt_file}</li>
 *   <li>{@link IOException} (file troncato, pagina illeggibile) → {@code corrupt_file}</li>
 *   <li>password errata su Jet/MSISAM legacy (Jackcess non la verifica
 *       all'open) → confronto con {@code getDatabasePassword()} → {@code wrong_password}</li>
 * </ul>
 *
 * <p>Classpath di runtime: jackcess-5.0.4 + jackcess-encrypt-5.0.2 +
 * bcprov-jdk18on-1.78 (tutti in {@code tools/lib}).</p>
 */
public class MnyHelper {

    static final DateTimeFormatter DATE_F = DateTimeFormatter.ofPattern("yyyy-MM-dd");
    static final DateTimeFormatter DTIME_F = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");

    /** Password del fixture protetto (sintetica: nessun dato personale). */
    static final String FIXTURE_PASSWORD = "money-test";

    // ------------------------------------------------------------------
    // spec delle tabelle dei fixture: "nome \t chiavi-pk (| oppure vuota)
    // \t colonna:TIPO,..." — gli elenchi delle colonne sono quelli REALI
    // di schema.json (export di papa.mny), così il fixture ha la stessa
    // forma del database vero; i valori sono quelli di
    // scripts/make_test_db.py (stessi dati sintetici).
    // ------------------------------------------------------------------
    static final String[] SPECS = {
        "ACCT\thacct\thacct:LONG,ast:LONG,at:LONG,szAls:TEXT,szFull:TEXT,hacctRel:LONG,haddr:LONG,amtLimit:MONEY,amtOpen:MONEY,amtOpenRec:MONEY,amtEndRec:MONEY,dtOpen:SHORT_DATE_TIME,dtEndRec:SHORT_DATE_TIME,dtOpenRec:SHORT_DATE_TIME,fFavorite:BOOLEAN,fClosed:BOOLEAN,fInRec:BOOLEAN,fTaxRel:BOOLEAN,fRetirement:BOOLEAN,mComment:MEMO,hfi:LONG,mContact:MEMO,mFax:MEMO,mVoice:MEMO,hcrnc:LONG,fVatEnabled:BOOLEAN,grp:LONG,fStmtRequested:BOOLEAN,mNum:MEMO,fAutobalance:BOOLEAN,fDebtPlan:BOOLEAN,cpm:LONG,dIntRate:DOUBLE,dtIntRateChg:SHORT_DATE_TIME,dIntRateChg:DOUBLE,frqDebtPay:LONG,cFrqInstDebtPay:DOUBLE,dtNextDebtPay:SHORT_DATE_TIME,dPayRateMin:DOUBLE,amtPayMin:MONEY,amtSpending:MONEY,hcatInterest:LONG,hcatPrincipal:LONG,hcatService:LONG,hcatOpenAdj:LONG,hcatEndAdj:LONG,fEmpMatch:BOOLEAN,fEmpMatchPost:BOOLEAN,hcatEmpMatch:LONG,hcatEmpMatchPost:LONG,fAdjustAmtPost:BOOLEAN,amtBalloon:MONEY,amtPI:MONEY,amtPayment:MONEY,frq:LONG,cFrqInst:DOUBLE,frqCpd:LONG,cFrqInstCpd:DOUBLE,iPmtMax:LONG,rateUser:DOUBLE,rateCalc:DOUBLE,rateAPR:DOUBLE,fCanadian:BOOLEAN,fCoupon:BOOLEAN,fLent:BOOLEAN,fARM:BOOLEAN,dtNextAdj:SHORT_DATE_TIME,frqAdj:LONG,cFrqInstAdj:DOUBLE,ctrnPartialChecks:LONG,fGotInterest:BOOLEAN,fGotService:BOOLEAN,szIdPrint:TEXT,mIntraSyncToken:MEMO,mRecIntraSyncToken:MEMO,mBankMailSyncToken:MEMO,mPmtSyncToken:MEMO,mRecPmtSyncToken:MEMO,mInvMailSyncToken:MEMO,lDebtHtrn:LONG,dtClose:SHORT_DATE_TIME,grfAdvice:LONG,dtCBPost:SHORT_DATE_TIME,lCB:LONG,olatHint:LONG,dtCBCut:SHORT_DATE_TIME,lHcrncOrig:LONG,fBusiness:BOOLEAN,lHacctBonus:LONG,lHacctMonthly:LONG,fTaxExport:BOOLEAN,uat:LONG,dtSerial:SHORT_DATE_TIME,fUpdated:BOOLEAN,fWatch:BOOLEAN,fAutoRecon:BOOLEAN,fIueIncomplete:BOOLEAN,amtOpenSaved:MONEY,lHcrncOpenSaved:LONG,Balance Sort:LONG,fAdvAbove:BOOLEAN,amtAdvAbove:MONEY,fAdvBelow:BOOLEAN,amtAdvBelow:MONEY",
        "BGT\thbgt\thbgt:LONG,szFull:TEXT,bf:LONG,dtStart:SHORT_DATE_TIME,dtEnd:SHORT_DATE_TIME,dtSerial:SHORT_DATE_TIME",
        "BGT_ITM\thbgtitm\thbgtitm:LONG,hbgt:LONG,hcat:LONG,szFull:TEXT,bit:LONG,bif:LONG,amtMonthly:MONEY,amtOccasional:MONEY,amt1:MONEY,amt2:MONEY,amt3:MONEY,amt4:MONEY,amt5:MONEY,amt6:MONEY,amt7:MONEY,amt8:MONEY,amt9:MONEY,amt10:MONEY,amt11:MONEY,amt12:MONEY,dtSerial:SHORT_DATE_TIME",
        "CAT\thcat\thcat:LONG,hct:LONG,nLevel:LONG,hcatParent:LONG,szFull:TEXT,szAls:TEXT,mComment:MEMO,fCalc:BOOLEAN,amtTotal:MONEY,fTax:BOOLEAN,dVat:DOUBLE,lConcept:LONG,lType:LONG,fBusiness:BOOLEAN,dtSerial:SHORT_DATE_TIME,fAdvChart:BOOLEAN,fAdvOvr:BOOLEAN,amtAdvOvr:MONEY,fAdvBdgt:BOOLEAN,fAdvClose:BOOLEAN",
        "CNTRY\thcntry\thcntry:LONG,szFull:TEXT,szCode:TEXT,hcrncDef:LONG,fEuroConvertible:BOOLEAN,fEuroConverted:BOOLEAN,fOnlineEnabled:BOOLEAN,dtSerial:SHORT_DATE_TIME",
        "CRNC\thcrnc\thcrnc:LONG,szName:TEXT,lcid:LONG,rgbFormat:OLE,szIsoCode:TEXT,szSymbol:TEXT,fOnline:BOOLEAN,dtSerial:SHORT_DATE_TIME",
        "CRNC_EXCHG\thcrncFrom|hcrncTo\thcrncFrom:LONG,hcrncTo:LONG,rate:DOUBLE,dt:SHORT_DATE_TIME,fReversed:BOOLEAN",
        "CT\thct\thct:LONG,szFull:TEXT,fldTrn:LONG,szFullAlt:TEXT,ctid:LONG,dtSerial:SHORT_DATE_TIME",
        "FI\thfi\thfi:LONG,szFull:TEXT,haddr:LONG,grfsvcSupported:LONG,fHidden:BOOLEAN,mComment:MEMO,szBdsId:MEMO,fit:LONG,mBdsLookup:MEMO,fOEMDisabled:BOOLEAN,mActiveStmtURL:MEMO,mLogoLPath:MEMO,mLogoSPath:MEMO,mBankAdPath:MEMO,mBankAdURL:MEMO,dtLastBdsUpdate:SHORT_DATE_TIME,fBdsUpdate:BOOLEAN,mTradingURL:MEMO,haddrPOL:LONG,mNewsURL:MEMO,mWebPayURL:MEMO,mWebSignupURL:MEMO,mWebServicesURL:MEMO,mSetupFileURL:MEMO,mUrlMNN:MEMO,szUIDLabel:TEXT,szPwdLabel:TEXT,fMatchedFIP:BOOLEAN,fipdrv:LONG,dtSerial:SHORT_DATE_TIME,rgbLogoL:OLE,rgbLogoS:OLE,fDisallowThirdParty:BOOLEAN",
        "PAY\thpay\thpay:LONG,hpayParent:LONG,haddr:LONG,mComment:MEMO,fHidden:BOOLEAN,szAls:TEXT,szFull:TEXT,mAcctNum:MEMO,mBankId:MEMO,mBranchId:MEMO,mUserAcctAtPay:MEMO,mIntlChkSum:MEMO,mCompanyName:MEMO,mContact:MEMO,haddrBill:LONG,haddrShip:LONG,mCellPhone:MEMO,mPager:MEMO,mWebPage:MEMO,terms:LONG,mPmtType:MEMO,mCCNum:MEMO,dtCCExp:SHORT_DATE_TIME,dDiscount:DOUBLE,dRateTax:DOUBLE,fVendor:BOOLEAN,fCust:BOOLEAN,rgbEntryId:OLE,dtLastModified:SHORT_DATE_TIME,lContactData:LONG,shippref:LONG,fNoRecurringBill:BOOLEAN,dtSerial:SHORT_DATE_TIME",
        "SEC\thsec\thsec:LONG,szExchg:TEXT,szFull:TEXT,szSymbol:TEXT,mComment:MEMO,amt:MONEY,dtMaturity:SHORT_DATE_TIME,dtSplit:SHORT_DATE_TIME,sct:LONG,fHidden:BOOLEAN,fTaxExempt:BOOLEAN,sic:LONG,fOLQuotes:BOOLEAN,mUIDType:MEMO,mUID:MEMO,dtLastHistQuote:SHORT_DATE_TIME,fGetHistQuotes:BOOLEAN,d52WeekHigh:DOUBLE,d52WeekLow:DOUBLE,dSharesOutstanding:DOUBLE,cbt:LONG,hcrnc:LONG,hcntry:LONG,fEuroPriceDownloaded:BOOLEAN,fEuroDialogDisabled:BOOLEAN,fWatch:BOOLEAN,dCapitalization:DOUBLE,hsecLink:LONG,dIntRate:DOUBLE,frqIntPmt:LONG,cFrqInstIntPmt:DOUBLE,sctsub:LONG,rating:LONG,dtCall:SHORT_DATE_TIME,szIssuer:TEXT,dtLastUpdate:SHORT_DATE_TIME,dtFYI:SHORT_DATE_TIME,dBid:DOUBLE,dAsk:DOUBLE,dBeta:DOUBLE,dPercentCash:DOUBLE,dPercentEquity:DOUBLE,dPercentDebt:DOUBLE,dPercentOther:DOUBLE,dDividendYield:DOUBLE,dTargetHigh:DOUBLE,dTargetLow:DOUBLE,amtEPS:MONEY,size:LONG,dtFYILastRead:SHORT_DATE_TIME,dtNewsLastRead:SHORT_DATE_TIME,dtNews:SHORT_DATE_TIME,sat:LONG,dPercentStockS:DOUBLE,dPercentStockM:DOUBLE,dPercentStockL:DOUBLE,fViewInCrnc:BOOLEAN,dtSerial:SHORT_DATE_TIME,mCusip:MEMO,mNewsURL:MEMO,fAdvHigh:BOOLEAN,amtAdvHigh:DOUBLE,fAdvLow:BOOLEAN,amtAdvLow:DOUBLE,dAdvLast:DOUBLE",
        "SIC\tsic\tsic:LONG,hcat:LONG",
        "SOQ\thsoq\thsoq:LONG,hsec:LONG,hacct:LONG,dQty:DOUBLE,mcoId:LONG,dtSerial:SHORT_DATE_TIME,fUpdated:BOOLEAN",
        "SP\thsp\thsp:LONG,hsec:LONG,dt:SHORT_DATE_TIME,src:LONG,dPrice:DOUBLE,fFractPrice:BOOLEAN,dStrike:DOUBLE,fFractStrike:BOOLEAN,dOpen:DOUBLE,fFractOpen:BOOLEAN,dHigh:DOUBLE,fFractHigh:BOOLEAN,dLow:DOUBLE,fFractLow:BOOLEAN,dPE:DOUBLE,fFractPE:BOOLEAN,dtExpire:SHORT_DATE_TIME,fClosing:BOOLEAN,vol:LONG,hss:LONG,dChange:DOUBLE,fFractChange:BOOLEAN,dtSerial:SHORT_DATE_TIME",
        "TRN\thtrn\thtrn:LONG,hacct:LONG,hacctLink:LONG,hpay:LONG,dt:SHORT_DATE_TIME,dtSent:SHORT_DATE_TIME,dtCleared:SHORT_DATE_TIME,dtPost:SHORT_DATE_TIME,cs:LONG,hsec:LONG,amt:MONEY,szId:TEXT,hcat:LONG,frq:LONG,fDefPmt:BOOLEAN,mMemo:MEMO,oltt:LONG,grfEntryMethods:LONG,ps:LONG,amtVat:MONEY,grftt:LONG,act:LONG,cFrqInst:DOUBLE,hcls1:LONG,hcls2:LONG,fPrint:BOOLEAN,mFiStmtId:MEMO,olst:LONG,fDebtPlan:BOOLEAN,grfstem:LONG,cpmtsRemaining:LONG,instt:LONG,htrnSrc:LONG,payt:LONG,grftf:LONG,lHtxsrc:LONG,lHcrncUser:LONG,amtUser:MONEY,amtVATUser:MONEY,tef:LONG,fRefund:BOOLEAN,fReimburse:BOOLEAN,dtSerial:SHORT_DATE_TIME,fUpdated:BOOLEAN,fCCPmt:BOOLEAN,fDefBillAmt:BOOLEAN,fDefBillDate:BOOLEAN",
        "TRN_INV\thtrn\thtrn:LONG,dPrice:DOUBLE,qty:DOUBLE,amtCmn:MONEY,fFract:BOOLEAN,lott:LONG,amtCmnUser:MONEY,amtInt:MONEY",
        "TRN_XFER\thtrnFrom\thtrnFrom:LONG,htrnLink:LONG",
        "Odd Name\thid\thid:LONG,val:TEXT,mData:BINARY",
        "Report Custom Pool\thReport Custom Pool\thReport Custom Pool:LONG,szFull:TEXT,szAls:TEXT,fHidden:BOOLEAN,rptType:LONG,rptSub:LONG,tvTrans:LONG,rgbSRPT:OLE,szTitle:TEXT,grfView:LONG",
    };

    // ------------------------------------------------------------------
    // main
    // ------------------------------------------------------------------
    public static void main(String[] args) throws Exception {
        if (args.length < 1) usage();
        String mode = args[0];
        switch (mode) {
            case "inspect": {
                if (args.length < 2) usage();
                inspect(new File(args[1]));
                break;
            }
            case "export": {
                if (args.length < 3) usage();
                export(new File(args[1]), new File(args[2]));
                break;
            }
            case "make": {
                if (args.length < 2) usage();
                make(new File(args[1]));
                break;
            }
            default:
                usage();
        }
    }

    static void usage() {
        System.err.println("uso: MnyHelper <inspect|export|make> [argomenti]");
        System.err.println("  inspect <file.mny>           fatti JSON su stdout; password = prima riga di stdin");
        System.err.println("  export  <file.mny> <outdir>  schema.json + JSONL (come DumpMoney); password da stdin");
        System.err.println("  make    <outdir>             genera i fixture money_test.mny / money_test_pw.mny");
        System.exit(2);
    }

    // ------------------------------------------------------------------
    // inspect
    // ------------------------------------------------------------------
    static void inspect(File f) throws Exception {
        String password = readStdinLine();
        Database db = openVerified(f, password);
        String stored = db.getDatabasePassword();

        StringBuilder o = new StringBuilder();
        o.append("{\"ok\":true,\"bytes\":").append(f.length());
        Database.FileFormat fmt = db.getFileFormat();
        o.append(",\"format\":").append(jstr(fmt.name()));
        o.append(",\"formatFamily\":").append(jstr(family(fmt)));
        o.append(",\"product\":").append(jstrOrNull(product(f)));
        o.append(",\"passwordNeeded\":").append(stored != null && !stored.isEmpty());
        o.append(",\"tables\":[");

        List<String> names = new ArrayList<>(db.getTableNames());
        Collections.sort(names);
        long total = 0;
        boolean first = true;
        List<String> warnings = new ArrayList<>();
        for (String n : names) {
            Table tb = db.getTable(n);
            long rows;
            try {
                rows = countRows(tb);
            } catch (Exception e) {
                rows = -1;
                warnings.add("tabella " + n + " illeggibile: " + e);
            }
            total += Math.max(rows, 0);
            if (!first) o.append(',');
            first = false;
            o.append("{\"name\":").append(jstr(n))
                    .append(",\"rows\":").append(rows)
                    .append(",\"system\":").append(tb.isSystem())
                    .append(",\"hidden\":").append(tb.isHidden()).append('}');
        }
        o.append("],\"tableCount\":").append(names.size());
        o.append(",\"rowCount\":").append(total);
        o.append(",\"warnings\":[");
        for (int i = 0; i < warnings.size(); i++) {
            if (i > 0) o.append(',');
            o.append(jstr(warnings.get(i)));
        }
        o.append("]}");

        db.close();
        emit(o.toString());
    }

    static long countRows(Table tb) throws IOException {
        long n = 0;
        for (Row r : tb) n++;
        return n;
    }

    // ------------------------------------------------------------------
    // export — stesso formato di tools/DumpMoney.java (schema.json +
    // <tabella>.jsonl), con l'aggiunta dei warning nel JSON di stdout.
    // ------------------------------------------------------------------
    static PrintWriter schema;
    static int tableCount = 0;
    static long totalRows = 0;
    static final Set<String> warnedTypes = new HashSet<>();
    static final List<String> warnings = new ArrayList<>();

    static void export(File mny, File outDir) throws Exception {
        String password = readStdinLine();
        Database db = openVerified(mny, password);
        outDir.mkdirs();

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
        StringBuilder tableFacts = new StringBuilder();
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

            long reported;
            try {
                reported = tb.getRowCount();
            } catch (Exception e) {
                reported = -1;
            }
            if (reported >= 0 && reported != n)
                warnings.add("tabella " + tname + ": rowCount " + reported + " != esportate " + n);

            // ---- intestazione tabella nello schema ----
            if (!firstT) schema.println("    ,");
            firstT = false;
            schema.println("    {");
            schema.println("      \"name\": " + jstr(tname) + ",");
            schema.println("      \"file\": " + jstr(fname) + ",");
            schema.println("      \"system\": " + tb.isSystem() + ",");
            schema.println("      \"hidden\": " + tb.isHidden() + ",");
            schema.println("      \"rowCount\": " + reported + ",");
            schema.println("      \"exported\": " + n + ",");
            schema.println("      \"created\": " + jstrOrNull(iso(tb.getCreatedDate())) + ",");
            schema.println("      \"updated\": " + jstrOrNull(iso(tb.getUpdatedDate())) + ",");

            List<String> pk = new ArrayList<>();
            try {
                Index idx = tb.getPrimaryKeyIndex();
                if (idx != null) for (Index.Column ic : idx.getColumns()) pk.add(ic.getName());
            } catch (Exception e) { /* nessuna PK */ }
            schema.print("      \"primaryKey\": [");
            for (int i = 0; i < pk.size(); i++) {
                if (i > 0) schema.print(", ");
                schema.print(jstr(pk.get(i)));
            }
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

            if (tableCount > 1) tableFacts.append(',');
            tableFacts.append("{\"name\":").append(jstr(tname))
                    .append(",\"file\":").append(jstr(fname))
                    .append(",\"rows\":").append(n)
                    .append(",\"rowCount\":").append(reported).append('}');
        }

        schema.println("  ]");
        schema.println("}");
        schema.close();

        db.close();

        StringBuilder o = new StringBuilder();
        o.append("{\"ok\":true,\"source\":").append(jstr(mny.getName()));
        o.append(",\"bytes\":").append(mny.length());
        o.append(",\"tables\":[").append(tableFacts).append(']');
        o.append(",\"rows\":").append(totalRows);
        o.append(",\"warnings\":[");
        for (int i = 0; i < warnings.size(); i++) {
            if (i > 0) o.append(',');
            o.append(jstr(warnings.get(i)));
        }
        o.append("]}");
        emit(o.toString());
    }

    // ------------------------------------------------------------------
    // make — genera e auto-verifica i fixture sintetici
    // ------------------------------------------------------------------
    static void make(File outDir) throws Exception {
        outDir.mkdirs();
        File plain = new File(outDir, "money_test.mny");
        File pw = new File(outDir, "money_test_pw.mny");
        plain.delete();
        pw.delete();

        buildFixture(plain, null);
        buildFixture(pw, FIXTURE_PASSWORD);

        Map<String, List<Map<String, Object>>> rows = dataset();
        long expectedTotal = 0;
        for (List<Map<String, Object>> v : rows.values()) expectedTotal += v.size();

        StringBuilder files = new StringBuilder();
        int fileIdx = 0;
        for (File f : new File[]{plain, pw}) {
            String wantPw = f == pw ? FIXTURE_PASSWORD : null;
            int tableCount = 0;
            long rowCount = 0;
            try (Database db = new DatabaseBuilder(f)
                    .setReadOnly(true)
                    .setCodecProvider(new CryptCodecProvider(wantPw == null ? "" : wantPw))
                    .open()) {
                String stored = db.getDatabasePassword();
                boolean need = stored != null && !stored.isEmpty();
                if (need != (wantPw != null))
                    throw new IllegalStateException(f.getName() + ": passwordNeeded " + need + ", atteso " + (wantPw != null));
                if (wantPw != null && !wantPw.equals(stored))
                    throw new IllegalStateException(f.getName() + ": password letta '" + stored + "' != '" + wantPw + "'");

                for (Map.Entry<String, List<Map<String, Object>>> e : rows.entrySet()) {
                    Table tb = db.getTable(e.getKey());
                    long n = countRows(tb);
                    if (n != e.getValue().size())
                        throw new IllegalStateException(f.getName() + "/" + e.getKey() + ": " + n + " righe, attese " + e.getValue().size());
                    spotCheck(tb, e.getKey(), e.getValue());
                    tableCount++;
                    rowCount += n;
                }
                if (rowCount != expectedTotal)
                    throw new IllegalStateException(f.getName() + ": totale " + rowCount + " != " + expectedTotal);
            }

            if (fileIdx > 0) files.append(',');
            fileIdx++;
            files.append("{\"path\":").append(jstr(f.getName()))
                    .append(",\"bytes\":").append(f.length())
                    .append(",\"format\":\"V2000\"")
                    .append(",\"passwordNeeded\":").append(wantPw != null)
                    .append(",\"tableCount\":").append(tableCount)
                    .append(",\"rowCount\":").append(rowCount).append('}');
        }

        emit("{\"ok\":true,\"files\":[" + files + "]}");
    }

    /**
     * Costruisce un file .mny V2000 con le 18 tabelle del fixture.
     *
     * <p>Nessun {@code setCharset}: il default Jet4 è UTF-16LE e il template
     * vuoto di Jackcess ha il catalogo di sistema in UTF-16LE — forzare
     * UTF-8 fa fallire {@code create()} ("Did not find required parent
     * table id"). UTF-16LE codifica senza problemi € e i caratteri di
     * controllo del fixture.</p>
     */
    static void buildFixture(File f, String password) throws Exception {
        Database db = new DatabaseBuilder(f)
                .setFileFormat(Database.FileFormat.V2000)
                .create();
        try {
            Map<String, Table> tables = new LinkedHashMap<>();
            for (String spec : SPECS) {
                String[] p = spec.split("\t", 3);
                TableBuilder tb = new TableBuilder(p[0]);
                for (String cs : p[2].split(",")) {
                    int i = cs.indexOf(':');
                    tb.addColumn(new ColumnBuilder(cs.substring(0, i), DataType.valueOf(cs.substring(i + 1))));
                }
                if (!p[1].isEmpty()) tb.setPrimaryKey(p[1].split("\\|"));
                tables.put(p[0], tb.toTable(db));
            }
            Map<String, List<Map<String, Object>>> rows = dataset();
            for (Map.Entry<String, List<Map<String, Object>>> e : rows.entrySet()) {
                Table t = tables.get(e.getKey());
                if (t == null) throw new IllegalStateException("nessuna tabella per il dataset '" + e.getKey() + "'");
                for (Map<String, Object> m : e.getValue()) t.addRowFromMap(m);
            }
            if (password != null) new JetPasswordHandler(db).setPassword(password);
        } finally {
            db.close();
        }
    }

    /**
     * Verifiche puntuali: confronta OGNI riga attesa (chiavi + valori,
     * MONEY con compareTo) con quella letta dal file — copre i valori che
     * i test Rust aspettano dal fixture (€ , caratteri di controllo, hex,
     * date null, account dangling...).
     */
    static void spotCheck(Table tb, String name, List<Map<String, Object>> expected) throws IOException {
        List<String> pkCols = new ArrayList<>();
        for (Index.Column ic : tb.getPrimaryKeyIndex().getColumns()) pkCols.add(ic.getName());

        // indicizza le righe lette per tupla di PK
        Map<String, Row> byPk = new LinkedHashMap<>();
        for (Row r : tb) {
            StringBuilder key = new StringBuilder();
            for (String c : pkCols) key.append(r.get(c)).append('\u0000');
            byPk.put(key.toString(), r);
        }

        for (Map<String, Object> want : expected) {
            StringBuilder key = new StringBuilder();
            for (String c : pkCols) key.append(want.get(c)).append('\u0000');
            Row got = byPk.get(key.toString());
            if (got == null)
                throw new IllegalStateException(name + ": riga " + key + " non trovata");
            for (Map.Entry<String, Object> e : want.entrySet()) {
                Object g = got.get(e.getKey());
                Object w = e.getValue();
                if (w instanceof BigDecimal) {
                    // MONEY: Jackcess restituisce BigDecimal (scala 4) — compareTo
                    if (!(g instanceof BigDecimal) || ((BigDecimal) g).compareTo((BigDecimal) w) != 0)
                        throw new IllegalStateException(name + "." + e.getKey() + ": " + g + " != " + w);
                } else if (w instanceof byte[] && g instanceof byte[]) {
                    if (!Arrays.equals((byte[]) w, (byte[]) g))
                        throw new IllegalStateException(name + "." + e.getKey() + ": " + hex((byte[]) g) + " != " + hex((byte[]) w));
                } else if (w instanceof Number && g instanceof Number) {
                    // LONG: Jackcess restringe a Integer quando ci sta — confronta numericamente
                    if (((Number) w).doubleValue() != ((Number) g).doubleValue())
                        throw new IllegalStateException(name + "." + e.getKey() + ": " + g + " != " + w);
                } else if (!Objects.equals(g, w)) {
                    throw new IllegalStateException(name + "." + e.getKey() + ": " + g + " != " + w);
                }
            }
        }
    }

    // ------------------------------------------------------------------
    // dataset — gli stessi valori sintetici di scripts/make_test_db.py,
    // proiettati sulle colonne reali (i valori extra restano null).
    // ------------------------------------------------------------------
    static Map<String, List<Map<String, Object>>> dataset() {
        Map<String, List<Map<String, Object>>> rows = new LinkedHashMap<>();

        rows.put("CRNC", List.of(
                row("hcrnc", 24L, "szName", "Lira italiana", "szIsoCode", "ITL", "szSymbol", "L."),
                row("hcrnc", 43L, "szName", "Euro", "szIsoCode", "EUR", "szSymbol", "€"),
                row("hcrnc", 999L, "szName", "Test currency", "szIsoCode", "TEST", "szSymbol", "T")));

        rows.put("FI", List.of(
                row("hfi", 10L, "szFull", "Banca di Test"),
                row("hfi", 11L, "szFull", "Cassa Test")));

        rows.put("CNTRY", List.of(
                row("hcntry", 1L, "szFull", "Testland", "szCode", "TL", "hcrncDef", 43L,
                        "fEuroConvertible", false, "fEuroConverted", false, "fOnlineEnabled", false)));

        rows.put("ACCT", List.of(
                row("hacct", 1L, "szFull", "Test corrente", "szAls", "TEST CORRENTE",
                        "hcrnc", 43L, "fClosed", false, "at", 0L, "hfi", 10L),
                row("hacct", 2L, "szFull", "Test risparmi", "szAls", "TEST RISPARMI",
                        "hcrnc", 43L, "fClosed", false, "at", 2L),
                row("hacct", 3L, "szFull", "Test lire", "szAls", "TEST LIRE",
                        "hcrnc", 24L, "fClosed", true, "dtOpen", dt("1999-01-01"), "amtOpen", M("-90000.0"),
                        "dtEndRec", dt("2002-12-31"), "amtEndRec", M("-97000.0"), "at", 5L, "hfi", 11L),
                row("hacct", 4L, "szFull", "Test altro", "szAls", "TEST ALTRO",
                        "hcrnc", 999L, "fClosed", false, "at", 63L, "hfi", 99L)));

        // Issue #28: gli stessi hct di scripts/make_test_db.py —
        // «Spese» (1) condivide il gruppo tra il sottoalbero Alimentari
        // e il sottoalbero non correlato Tempo libero; «Redditi» (2)
        // tiene solo Stipendio; Viaggi (figlio di Tempo libero) resta
        // SENZA gruppo (hct null) — il caso "mai inferire".
        rows.put("CAT", List.of(
                row("hcat", 10L, "szFull", "Alimentari", "hct", 1L, "nLevel", 0L, "fTax", false),
                row("hcat", 11L, "szFull", "Supermercato", "hcatParent", 10L, "hct", 1L, "nLevel", 1L, "fTax", false),
                row("hcat", 12L, "szFull", "Stipendio", "hct", 2L, "nLevel", 0L, "fTax", true),
                row("hcat", 13L, "szFull", "Tempo libero", "hct", 1L, "nLevel", 0L, "fTax", false),
                row("hcat", 14L, "szFull", "Ristoranti", "hcatParent", 13L, "hct", 1L, "nLevel", 1L, "fTax", false),
                row("hcat", 15L, "szFull", "Viaggi", "hcatParent", 13L, "nLevel", 1L, "fTax", false)));

        // Issue #30: il ctid fissa lo slot posizionale (1/2) che le
        // colonne TRN.hcls1/hcls2 referenziano — stessi valori di
        // scripts/make_test_db.py.
        rows.put("CT", List.of(
                row("hct", 1L, "szFull", "Spese", "ctid", 1L),
                row("hct", 2L, "szFull", "Redditi", "ctid", 2L)));

        rows.put("PAY", List.of(
                row("hpay", 100L, "szFull", "Supermercati Test", "fHidden", false),
                row("hpay", 101L, "szFull", "Datore Test", "fHidden", true)));

        rows.put("SIC", List.of(
                row("sic", 5411L, "hcat", 10L),
                row("sic", 5812L, "hcat", 11L),
                row("sic", 6012L, "hcat", 12L)));

        rows.put("SEC", List.of(
                row("hsec", 200L, "szFull", "Test Index", "szSymbol", "$TEST:IDX",
                        "hcrnc", 43L, "hcntry", 1L, "fWatch", false, "dIntRate", 0.0),
                row("hsec", 201L, "szFull", "Test Obbligazione", "szSymbol", "$TEST:BOND",
                        "hcrnc", 43L, "hcntry", 1L, "fWatch", false,
                        "dtMaturity", dt("2030-12-31"), "dIntRate", 3.5),
                row("hsec", 202L, "szFull", "Test Watchlist", "szSymbol", "$TEST:WATCH",
                        "hcrnc", 43L, "hcntry", 1L, "fWatch", true),
                row("hsec", 203L, "szFull", "Test Titolo ITL",
                        "hcrnc", 24L, "hcntry", 1L, "fWatch", false),
                row("hsec", 204L, "szFull", "Test Senza Prezzo", "szSymbol", "$TEST:NOPE",
                        "hcrnc", 43L, "hcntry", 1L, "fWatch", false)));

        rows.put("SOQ", List.of(
                row("hsoq", 1L, "hsec", 200L, "hacct", 1L, "dQty", 10.0, "dtSerial", dt("2026-04-20"), "fUpdated", true),
                row("hsoq", 2L, "hsec", 201L, "hacct", 1L, "dQty", 5.0, "dtSerial", dt("2026-04-20"), "fUpdated", true),
                row("hsoq", 3L, "hsec", 203L, "hacct", 1L, "dQty", 2.0, "dtSerial", dt("2026-04-20"), "fUpdated", true),
                row("hsoq", 4L, "hsec", 204L, "dQty", 3.0, "dtSerial", dt("2026-04-20"), "fUpdated", true)));

        rows.put("SP", List.of(
                row("hsp", 100L, "hsec", 200L, "dt", dt("2026-01-02"), "src", 1L, "dPrice", 20.0, "fClosing", false),
                row("hsp", 101L, "hsec", 200L, "dt", dt("2026-06-15"), "src", 1L, "dPrice", 24.0, "fClosing", false),
                row("hsp", 102L, "hsec", 201L, "dt", dt("2020-01-02"), "src", 1L, "dPrice", 100.0, "fClosing", false),
                row("hsp", 103L, "hsec", 203L, "dt", dt("2026-06-15"), "src", 1L, "dPrice", 1000.0, "fClosing", false),
                row("hsp", 104L, "hsec", 202L, "dt", dt("2026-06-01"), "src", 1L, "dPrice", 50.0, "fClosing", false)));

        rows.put("TRN_INV", List.of(
                row("htrn", 1004L, "dPrice", 1.0, "qty", 10.0, "amtCmn", M("0.0"), "fFract", false, "lott", 1L)));

        rows.put("CRNC_EXCHG", List.of(
                row("hcrncFrom", 43L, "hcrncTo", 24L, "rate", 1936.27, "dt", dt("2001-01-10"), "fReversed", false)));

        // Issue #30: hcls1/hcls2 — stessa matrice di forme di
        // scripts/make_test_db.py (handle valido, sentinelle -1/NULL,
        // handle pendente su categoria non-item, assignment cross-slot).
        rows.put("TRN", List.of(
                row("htrn", 1000L, "hacct", 1L, "hcat", 10L, "hpay", 100L, "dt", dt("2026-01-05"),
                        "amt", M("-50.25"), "amtVat", M("11.05"), "mMemo", "spesa test",
                        "lHcrncUser", 43L, "amtUser", M("-50.25"), "frq", -1L,
                        "hcls1", 10L),
                row("htrn", 1001L, "hacct", 1L, "hcat", 12L, "hpay", 101L, "dt", dt("2026-02-01"),
                        "amt", M("1500.00"), "mMemo", "stipendio test",
                        "lHcrncUser", 43L, "amtUser", M("1500.00"), "frq", 3L,
                        "hcls2", 12L),
                row("htrn", 1002L, "hacct", 2L, "dt", dt("2026-03-15"),
                        "amt", M("100.00"), "lHcrncUser", 43L, "amtUser", M("100.00"), "frq", -1L,
                        "hcls1", -1L),
                row("htrn", 1003L, "hacct", 3L, "hcat", 11L, "hpay", 100L, "dt", dt("2001-06-01"),
                        "amt", M("-97000.00"), "mMemo", "spesa in lire",
                        "lHcrncUser", 43L, "amtUser", M("-97.0"), "frq", -1L,
                        "hcls1", 11L),
                row("htrn", 1004L, "hacct", 1L, "hcat", 10L, "hsec", 200L, "dt", dt("2026-04-20"),
                        "amt", M("-10.00"), "lHcrncUser", 43L, "amtUser", M("-10.00"), "frq", 5L,
                        "hcls2", -1L),
                row("htrn", 1005L, "hacct", 2L, "hcat", 12L, "hpay", 101L, "dt", dt("2026-05-05"),
                        "amt", M("25.50"), "lHcrncUser", 43L, "amtUser", M("25.50"), "frq", -1L,
                        "hcls2", 14L),
                row("htrn", 1006L, "hacct", 1L, "amt", M("0.0"),
                        "lHcrncUser", 43L, "amtUser", M("0.0"), "frq", -1L,
                        "hcls1", 15L)));

        rows.put("TRN_XFER", List.of(
                row("htrnFrom", 1001L, "htrnLink", 1002L),
                row("htrnFrom", 1005L, "htrnLink", 1006L)));

        rows.put("BGT", List.of(
                row("hbgt", 1L, "szFull", "Budget test 2026", "dtStart", dt("2026-01-01"), "dtEnd", dt("2026-12-31")),
                row("hbgt", 2L, "szFull", "")));

        rows.put("BGT_ITM", List.of(
                row("hbgtitm", 10L, "hbgt", 1L, "hcat", 10L, "szFull", "Cibo",
                        "amtMonthly", M("300.0"), "amtOccasional", M("0.0")),
                row("hbgtitm", 11L, "hbgt", 1L, "amtMonthly", M("0.0"), "amtOccasional", M("50.0")),
                row("hbgtitm", 12L, "hbgt", 2L, "hcat", 11L, "amtMonthly", M("100.0"), "amtOccasional", M("0.0"))));

        rows.put("Odd Name", List.of(
                row("hid", 1L, "val", "\"; DROP TABLE ACCT; --", "mData", hex("deadbeef")),
                row("hid", 2L, "val", "injection bait")));

        rows.put("Report Custom Pool", List.of(
                row("hReport Custom Pool", 1L, "szFull", "Report Custom Pool")));

        return rows;
    }

    // ------------------------------------------------------------------
    // apertura + verifica password (ispettore comune a inspect/export)
    // ------------------------------------------------------------------
    static Database openVerified(File f, String password) throws Exception {
        long bytes = f.exists() ? f.length() : -1;
        Database db;
        try {
            db = new DatabaseBuilder(f)
                    .setReadOnly(true)
                    .setCodecProvider(new CryptCodecProvider(password == null ? "" : password))
                    .open();
        } catch (InvalidCredentialsException e) {
            fail(bytes, "wrong_password", "password errata (rifiutata dal formato)");
            return null;
        } catch (UnsupportedCodecException e) {
            String prod = product(f);
            boolean known = prod != null
                    && (prod.startsWith("MSISAM") || prod.startsWith("Standard Jet") || prod.startsWith("Standard ACE"));
            fail(bytes, known ? "unsupported_format" : "corrupt_file",
                    known ? "formato non supportato: " + prod : "file illeggibile: " + e.getMessage());
            return null;
        } catch (FileNotFoundException e) {
            fail(bytes, "helper_failed", "file non trovato: " + f);
            return null;
        } catch (IOException e) {
            fail(bytes, "corrupt_file", "lettura fallita: " + e.getMessage());
            return null;
        } catch (RuntimeException e) {
            fail(bytes, "helper_failed", String.valueOf(e));
            return null;
        }

        // Jackcess NON verifica la password Jet4/MSISAM-legacy all'open:
        // la si confronta con quella memorizzata nel file. Il confronto è
        // case-insensitive: MSISAM legacy apre con qualsiasi password
        // (il file reale di riferimento ha stored "GDIF" ma la password
        // utente funziona anche in minuscolo), quindi rifiutare per la
        // sola maiuscola sarebbe più severo del motore.
        String stored;
        try {
            stored = db.getDatabasePassword();
        } catch (IOException e) {
            stored = null;
        }
        if (stored != null && !stored.isEmpty()) {
            if (password == null || password.isEmpty()) {
                closeQuietly(db);
                fail(bytes, "wrong_password", "password richiesta");
                return null;
            }
            if (!stored.equalsIgnoreCase(password)) {
                closeQuietly(db);
                fail(bytes, "wrong_password", "password errata");
                return null;
            }
        }
        return db;
    }

    static String family(Database.FileFormat fmt) {
        String n = fmt.name();
        if (n.equals("MSISAM")) return "MSISAM";
        if (n.equals("V1997")) return "JET3";
        if (n.equals("GENERIC_JET4") || n.equals("V2000") || n.equals("V2003")) return "JET4";
        return "ACE"; // V2007, V2010, V2016, V2019
    }

    /** Nome motore dal byte 4..19 dell'header (fuori dalla regione mascherata). */
    static String product(File f) {
        try (RandomAccessFile raf = new RandomAccessFile(f, "r")) {
            if (raf.length() < 20) return null;
            byte[] b = new byte[15];
            raf.seek(4);
            raf.readFully(b);
            StringBuilder s = new StringBuilder();
            for (byte x : b) if (x != 0) s.append((char) (x & 0xFF));
            return s.toString();
        } catch (IOException e) {
            return null;
        }
    }

    static String readStdinLine() throws IOException {
        BufferedReader r = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String line = r.readLine();
        return line == null ? "" : line;
    }

    // ------------------------------------------------------------------
    // conversione valore -> JSON (identica a DumpMoney.java)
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
                        warnings.add("tipo non gestito: " + key + " (colonna " + c.getName()
                                + " di " + c.getTable().getName() + ") -> toString()");
                    return jstr(String.valueOf(v));
                }
            }
        } catch (Exception e) {
            String key = t.name() + ":" + e.getClass().getSimpleName();
            if (warnedTypes.add(key))
                warnings.add(t + " su " + c.getName() + ": " + e);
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
            return ts.toLocalDateTime().getYear() >= 10000 ? null : ts.toLocalDateTime().format(DATE_F);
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

    static byte[] hex(String h) {
        int n = h.length() / 2;
        byte[] b = new byte[n];
        for (int i = 0; i < n; i++)
            b[i] = (byte) Integer.parseInt(h.substring(i * 2, i * 2 + 2), 16);
        return b;
    }

    static String iso(LocalDateTime dt) {
        return dt == null ? null : dt.format(DTIME_F);
    }

    // ------------------------------------------------------------------
    // JSON: stringhe e nomi file (identici a DumpMoney.java)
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
    // utility
    // ------------------------------------------------------------------
    static Map<String, Object> row(Object... kv) {
        Map<String, Object> m = new LinkedHashMap<>();
        for (int i = 0; i < kv.length; i += 2) m.put((String) kv[i], kv[i + 1]);
        return m;
    }

    static Object M(String v) {
        return new BigDecimal(v);
    }

    static Object dt(String s) {
        return LocalDate.parse(s).atStartOfDay();
    }

    static void emit(String json) {
        System.out.println(json);
        System.out.flush();
    }

    static void fail(long bytes, String code, String message) {
        StringBuilder o = new StringBuilder();
        o.append("{\"ok\":false,\"code\":").append(jstr(code));
        if (bytes >= 0) o.append(",\"bytes\":").append(bytes);
        o.append(",\"message\":").append(jstr(message)).append('}');
        emit(o.toString());
        System.exit(3);
    }

    static void closeQuietly(Database db) {
        try {
            db.close();
        } catch (IOException ignored) {
        }
    }
}