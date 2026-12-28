# Microsoft Money — Guida funzionale e visuale per XMoney

**Versione:** 2.0 · **Data:** 25 dicembre 2026  
**Ambito:** Microsoft Money 2005–2007 e Money Plus Sunset, con riferimenti a edizioni precedenti.  
**Priorità:** P0 conti correnti, movimenti, gestione titoli, valorizzazione corrente e storica.

## 1. Scopo e metodo

Analisi indipendente del prodotto desktop Microsoft Money, per gli sviluppatori e gli agenti AI di XMoney. La fonte principale è il [manuale Money 2006][M06], pubblicato da Microsoft e consultabile attraverso un mirror, integrato da articoli storici Microsoft Knowledge Base, guide bancarie e materiali illustrativi.

Le immagini sono schermate autentiche di terzi, non mockup né template da riprodurre. Riferimento tecnico privato: la loro conservazione non implica autorizzazione alla redistribuzione pubblica. Il prodotto originale non è stato eseguito direttamente e il database SQLite personale non è stato fornito in questa sessione.

- **A:** documentazione Microsoft identificabile, anche archiviata, nelle edizioni indicate.
- **B:** evidenza visuale o corroborata.
- **C:** singola fonte secondaria o prova incompleta.
- **X:** requisito proposto per XMoney, non affermazione sull'originale.
- **?:** da accertare.

### Documentazione complementare e navigazione (v2.0)

- [Atlante visuale](visual-catalog.md): 41 nuove immagini, figure 9–49, suddivise per area e accompagnate da osservazioni e requisiti.
- [Approfondimenti funzionali](functional-addendum.md): importazione, ricorrenze, prezzi, report e criteri di verifica.
- [Provenienza e hash delle 49 immagini](image-sources.tsv).

L'insieme comprende 8 figure della prima edizione e 41 nuove. Fonti aggiuntive: galleria Money 2007 di Softpedia (SP07), galleria Sunset (SP), presentazione giapponese di Money Plus (PCW07), materiale illustrativo di Money Plus Deluxe (TEK), libro di Peter Weverka (W05) e supporto di MSMoneyQuotes (GAIH). Le schermate di siti MSN integrati non vanno confuse con funzionalità desktop/offline.

## 2. Mappa funzionale

| Area | Funzione storica | Priorità XMoney |
|---|---|---|
| Home | Riepilogo conti, attività, spese | P1 |
| Banking | Elenco conti, registro, trasferimenti, riconciliazione | P0 |
| Investing | Posizioni, operazioni, quote, storico, rendimenti | P0 |
| Reports | Report di conti e investimenti, patrimonio | P0 |
| Bills | Entrate e uscite pianificate | P1 |
| Budget | Obiettivi e controllo delle spese | P2 |
| Planning, Taxes, Business | Strumenti specialistici e regionali | P2 |

![Home di Microsoft Money 2007](images/home-2007.jpg)

*Figura 1 — My Money (2007), guida Huntington, pagina 2, punto 7 [H07]. Si riconoscono conti preferiti, promemoria e grafico delle spese. Risoluzione originale ridotta.*

**XMoney (X):** separare dashboard, conti, investimenti e report. Il patrimonio deriva da movimenti e posizioni, non è un totale modificabile indipendente.

## 3. Conti correnti (P0)

### ACC-001 — Creazione e classificazione dei conti

![Wizard di selezione banca o intermediario](images/account-wizard.jpg)

*Figura 2 — Money 2007, selezione di banca o broker; guida Huntington, pagina 1, punto 2 [H07].*

Vedere anche le figure 9–16 dell’[atlante](visual-catalog.md), in particolare la selezione degli account preesistenti e la configurazione dei conti.

La guida bancaria mostra la distinzione tra conti bancari, carte e conti di investimento, con possibilità di associare una banca [H07, A/B]. La procedura online è una caratteristica storica, non una garanzia che il servizio sia ancora disponibile.

**XMoney (X):** creazione manuale del conto senza collegamento obbligatorio alla banca; nome, identificativo, istituto, tipologia, valuta, data e saldo di apertura; chiusura del conto senza perdita della storia; distinzione fra conti monetari, debiti e depositi titoli.

### ACC-002 — Elenco conti e saldi

![Account List in Money Plus Sunset Home and Business](images/account-list.png)

*Figura 3 — Money Plus Sunset Home & Business, screenshot Softpedia [SP].*

**Osservazione (B):** raggruppamenti espandibili, subtotalizzazioni, indicazione di aggiornamento, movimenti da controllare, saldo bancario e saldo rettificato; un totale appare al fondo. I gruppi aziendali sono specifici dell'edizione raffigurata.

**XMoney (X):** lista con saldi calcolati a una data scelta, gruppo, valuta e stato; distinguere saldo registrato, saldo riconciliato e saldo comunicato dall'istituto. Non chiamare quest'ultimo «saldo disponibile» se la fonte non lo qualifica così.

### TRX-001 — Account Register essenziale

![Essential Register di Microsoft Money 2005](images/essential-register.jpg)

*Figura 4 — Registro essenziale di Money 2005, immagine pubblicata dal rivenditore [ND]. Conto dimostrativo; non è lo schermo del wizard di riconciliazione.*

**Osservazione (B):** elenco cronologico con data, riferimento, beneficiario/categoria e importo, ordinamento e intervallo temporale, riepilogo di estratto conto e rettifiche; le uscite vengono rappresentate fra parentesi.

### TRX-002 — Account Register avanzato

![Advanced Register e menu contestuale](images/register.jpg)

*Figura 5 — Registro avanzato: schermata attribuita a Money 2005 dalla fonte secondaria [REG]; edizione esatta non verificata.*

**Osservazione (B/C):** griglia con data, beneficiario, stato, pagamenti, depositi e saldo; azioni per inserimento, modifica e cancellazione; menu relativo a suddivisione, ricorrenza, ricerca e spostamento/copia. Il manuale distingue esplicitamente le modalità essenziale e avanzata [M06, cap. 6, fig. 6-1].

**XMoney (X):** registro unico con colonne configurabili, ricerca, filtro per date/categoria/beneficiario/stato, saldo progressivo e ordinamento stabile. La modifica di un'operazione non deve generare duplicati.

### TRX-003 — Categorie, beneficiari e movimenti suddivisi

Il manuale 2006 (cap. 6, sezione sulla suddivisione, fig. 6-2) documenta la ripartizione delle transazioni e l'organizzazione gerarchica delle categorie [M06, A]. La figura del registro avanzato mostra inoltre l'azione Split [REG, C].

**Modello proposto (X):**
- Transaction: conto, data, importo con segno, beneficiario, descrizione, stato;
- TransactionSplit: categoria, quota, eventuale memo;
- Category: gerarchia e natura;
- Payee: anagrafica riutilizzabile.

**Esempio sintetico:** spesa di 120 EUR ripartita in 80 EUR alimentari e 40 EUR casa. Il saldo cala di 120 EUR una sola volta; i report ricevono le due quote. La somma delle quote deve coincidere con il totale. Evitare floating point per gli importi monetari.

### TRX-004 — Trasferimenti fra conti

La KB80453 distingue un trasferimento dalle categorie di spesa nel report di budget delle versioni a cui si applica [KB80453, A]. Non va generalizzata la particolare soluzione alternativa del vecchio prodotto.

**XMoney (X):** un unico trasferimento logico con due lati collegati, registrati atomicamente. Esempio: 500 EUR dal conto A al conto B producono -500 e +500, senza alterare entrate/uscite esterne consolidate. Per valute diverse registrare entrambi gli importi, cambio, data e commissioni esplicite. Stabilire come gestire modifiche/cancellazioni e riconciliazioni dei due lati.

### REC-001 — Riconciliazione

La KB76422 documenta l'uso del saldo finale e della data di estratto conto, il confronto con il saldo iniziale, la selezione delle operazioni confermate dalla banca e il rilevamento delle differenze. L'esito positivo trasforma i movimenti selezionati in riconciliati [KB76422, A; Money 99–2006 nelle edizioni elencate].

Il manuale 2006 illustra il processo nella figura 6-5, ma non ho acquisito quella specifica immagine.

**XMoney (X):**
1. Selezionare conto, periodo e saldo finale.
2. Verificare saldo di partenza e scostamento.
3. Selezionare le operazioni appartenenti all'estratto.
4. Mostrare la differenza residua.
5. Confermare la sessione e conservare data, selezione e importo; eventuale rettifica deve essere esplicita, non silenziosa.

Casi di test: saldo errato, operazione duplicata, rettifica, annullamento della sessione, transazione non ancora regolata.

### ACC-003 — Importazione (P1)

La guida 2007 mostra che il prodotto scaricava movimenti bancari e permetteva l'abbinamento fra conti già configurati e nuovi conti trovati presso l'istituto [H07, A/B, pp. 2–4]. Compatibilità precisa dei formati, criteri di matching e comportamento dei duplicati da approfondire.

**XMoney (X):** importazione con anteprima, identificazione dell'origine, deduplicazione ripetibile, associazione del conto e conferma esplicita.

## 4. Titoli e investimenti (P0)

### INV-001 — Investing Home

![Investing Home in Money Plus Sunset](images/investing-home.png)

*Figura 6 — Money Plus Sunset Home & Business, screenshot Softpedia [SP].*

**Osservazione (B):** accessi separati al gestore del portafoglio, alla revisione, all'allocazione, a strumenti fiscali e agli avvisi. I link a servizi online sono storici e non dimostrano che Sunset possa ancora utilizzarli.

**XMoney (X):** distinguere investimento (strumento), deposito (contenitore delle posizioni), operazione (evento contabile), quotazione (osservazione) e liquidità del deposito. Un titolo può essere posseduto in più depositi; un titolo presente nella watchlist non è un possesso.

### PFM-001 — Portfolio Manager

![Portfolio Manager, vista Performance del 2004](images/portfolio-2004.jpg)

*Figura 7 — Schermata datata 11 agosto 2004, riprodotta nella slide 39 del materiale didattico FTMS [FTMS]. Versione esatta non dichiarata nella slide.*

![Portfolio Manager con posizione espansa](images/portfolio-manager.jpg)

*Figura 8 — Microsoft Money, vista Performance datata 30 settembre 2004, immagine pubblicata da Mario Delgado in un tutorial relativo a Money Sunset [OBS]. Il notebook la usa come riferimento; la data del dataset non prova l'edizione esatta.*

| Elemento osservato (B) | Significato funzionale |
|---|---|
| Vista e raggruppamento | Prospettiva e aggregazione configurabili |
| Data di riferimento | Vista riferita a un giorno |
| Nome e simbolo | Identificazione dello strumento |
| Ultimo prezzo e quantità | Base per la valorizzazione |
| Variazione giornaliera | Informazione di mercato distinta dai versamenti |
| Valore di mercato | Valore monetario delle posizioni |
| Income e Gain | Proventi e guadagni, concetti distinti |
| Totali di conto e complessivi | Aggregazione delle posizioni |
| Rendimento e indicazione ritardo | Performance e qualità temporale del dato |

Vedere anche le figure 17–19 dell’[atlante](visual-catalog.md): il Portfolio Manager 2007 include la watchlist degli indici, totali per conto e azioni contestuali, e Money Plus aggiunge un esempio di portafoglio popolato.

Il manuale 2006 (cap. 12, figg. 12-1/12-3) descrive viste personalizzabili, espansione delle attività per investimento e aggiornamento delle quotazioni [M06, A].

**Requisiti XMoney (X):** vista per deposito e per titolo aggregato, possibilità di espandere le posizioni in operazioni/lotti, riconciliazione fra riepilogo e dettaglio, valuta originale e di rendicontazione, prezzo recente e timestamp. Non ricreare la veste grafica legacy.

### SEC-001 — Anagrafica strumenti

**XMoney (X):** distinguere identificatore interno, ISIN se disponibile, ticker, mercato/MIC, valuta di negoziazione, tipo di strumento, denominazione e stato di quotazione. La stessa azione può essere negoziata in più mercati/valute. Non assumere che ticker o ISIN isolati identifichino ogni quotazione.

Per azioni, ETF/fondi e obbligazioni, definire convenzione di prezzo e quantità; per le obbligazioni verificare prezzo percentuale del nominale, rateo e importo di rimborso.

### INV-002 — Operazioni di investimento

La guida 2006 tratta compravendita e attività speciali; una guida secondaria sulle operazioni societarie descrive split, fusione e scissione, segnalando differenze fra edizioni [M06; AM, C].

La tabella è una **specifica proposta per XMoney**, non una trascrizione del catalogo operazioni originale.

| Evento | Quantità | Liquidità del conto | Costo di carico / altro |
|---|---|---|---|
| Acquisto | aumenta | diminuisce per esborso e costi | nuovo lotto |
| Vendita | diminuisce | aumenta per ricavo netto | realizzo del costo assegnato |
| Dividendo in denaro | invariata | aumenta per incasso netto | registrare lordo, ritenute, netto quando noti |
| Reinvestimento | aumenta | effetto monetario netto da verificare | nuovo lotto con provento associato |
| Cedola | invariata | aumenta | separare interesse dal capitale |
| Commissione | invariata, salvo casi particolari | diminuisce | distinguere costo di acquisto e spesa separata |
| Split | cambia | normalmente invariata | costo totale da preservare; prezzo unitario si adegua |
| Trasferimento titoli | spostamento tra depositi | normalmente invariata | preservare storia e costo quando applicabile |
| Rimborso / scadenza | diminuisce o si azzera | aumenta per capitale incassato | separare rimborso, cedola e realizzo |

Definire FIFO, identificazione specifica dei lotti o altri metodi solo dopo analisi delle esigenze e dei dati esistenti. Non identificare il costo fiscale con il solo costo contabile. Nessuna regola fiscale italiana è qui specificata.

## 5. Quotazioni attuali e andamento nel tempo (P0)

### PRC-001 — Update Prices e Price History

Il manuale Money 2006, cap. 12, indica sia aggiornamento da servizi MSN sia inserimento manuale di prezzo e data [M06, A]. La KB191537 sottolinea l'importanza di conservare quotazioni e operazioni anche dopo l'archiviazione [KB191537, A, edizioni storiche indicate nella KB].

La storica figura 12-6, *Stock Price History*, è descritta nel manuale come grafico comparativo fra investimenti e indici [M06, A]. La figura 12-6 specifica non è stata recuperata, ma l'analoga funzione è documentata visivamente nella figura 48, tratta da un libro didattico del 2005, e nella figura 49, menu pubblicato da Gaier Software.

![Confronto storico di investimento e indice in Money](images/money-price-history-comparison.png)

*Figura 48 — Schermata autentica tratta dalla figura 2-4 del libro di Weverka, p. 391; originale editoriale in scala di grigi, versione esatta non dichiarata [W05]. Il grafico confronta variazioni percentuali dei prezzi, non valori monetari delle posizioni.*

![Aggiornamento delle quotazioni](images/money-update-prices-menu.png)

*Figura 49 — Menu Money per aggiornamento automatico/manuale e selezione delle quotazioni, con annotazioni rosse della guida Gaier [GAIH].*

Un riscontro indipendente della presenza di confronti con altri strumenti/indici in Money 2000 proviene dalla discussione [GR00]. Per gli indicatori di operazioni sovrapposti al grafico in alcune edizioni, si veda [GR22] (solo link, contiene dati di un utente reale).

**XMoney (X):** progettare tre funzioni distinte:
1. Quotazione di mercato corrente di uno strumento.
2. Storico del suo prezzo.
3. Evoluzione del valore della posizione personale (quantità detenuta × prezzo, più eventuali componenti specifiche).
   
Un grafico del solo prezzo non è il grafico del portafoglio.

| Campo proposto | Funzione |
|---|---|
| instrument_id + listing_id | identificazione titolo e mercato |
| observation_time | data/ora della rilevazione |
| trading_date | giornata di mercato |
| price, currency | prezzo e valuta |
| quote_kind | live/ritardata/chiusura/manuale |
| provider | provenienza |
| adjustment_kind | serie grezza o rettificata |
| imported_at | data di acquisizione |
| quality_status | valido, obsoleto, mancante, stimato |

Il servizio MarketDataProvider dovrà avere implementazioni intercambiabili, memorizzazione SQLite, aggiornamento incrementale, gestione rate limit, errori e retry, capacità di backfill, aggiornamento FX e possibilità di import manuale. Un fallimento di aggiornamento non deve azzerare l'ultima quotazione valida. Nessun fornitore è stato selezionato né verificato per licenza o copertura.

### VAL-001 — Valorizzazione a una data

La KB316904 documenta in Money 2002 la generazione di un report di valore del portafoglio a una data passata [KB316904, A]. Ciò dimostra la funzione storica in quell'edizione, ma non le esatte regole di fallback.

**Algoritmo proposto (X):**
- ricostruire quantità per titolo e conto applicando gli eventi fino alla data richiesta;
- scegliere l'ultima quotazione valida non successiva a tale data, rispettando la convenzione dello strumento;
- convertire con cambio storico coerente con quella data;
- sommare liquidità e valori delle posizioni, senza doppio conteggio;
- segnalare quote mancanti oppure troppo vecchie; mai usare prezzi futuri per una valorizzazione passata;
- registrare provenienza e qualità e permettere un ricalcolo deterministico.

Attenzione alle serie rettificate per split/dividendi: non applicare contemporaneamente rettifica delle quantità e rettifica del prezzo senza verificare la convenzione. Per il patrimonio netto includere i debiti con segno coerente e contare ogni conto una sola volta.

### PER-001 — Guadagno e percentuale di guadagno

La KB181754 documenta una definizione specifica della vista Performance di Money 98–2004. Considera, tra gli elementi, valorizzazione finale, redditi, vendite, costo iniziale e acquisti. Il denominatore storico include valore iniziale e particolari flussi di acquisto/vendita allo scoperto [KB181754, A]. Non assumere che la stessa formula sia implementata identicamente nelle edizioni successive.

Per XMoney separare esplicitamente:
- valore attuale meno costo residuo (guadagno non realizzato);
- ricavi netti meno costo dei lotti venduti (realizzato);
- proventi e costi;
- risultato complessivo;
- rendimento percentuale, annualizzato e valuta di riferimento.

**Esempio sintetico (X):** 10 titoli comprati a 20 EUR e ancora detenuti, quotazione 24 EUR, nessuna commissione: costo 200 EUR, valore 240 EUR, guadagno non realizzato 40 EUR (20%). Un dividendo di 5 EUR è un provento separato e non aumenta automaticamente il costo di carico. Se reinvestito, occorre registrare anche l'acquisto.

### PER-002 — Rendimento annualizzato (evidenza particolarmente forte)

La KB131664 specifica l'uso del tasso interno di rendimento (IRR) con periodi giornalieri e capitalizzazione su 365 giorni [KB131664, A, Money 2007/Plus e versioni elencate].

Per flussi firmati F_j alle distanze temporali d_j in giorni:

**0 = Σ F_j / (1 + r)^(d_j/365)**

Qui r è il rendimento annualizzato. È una riparametrizzazione matematica della forma giornaliera documentata dalla KB.

La KB considera l'acquisto un esborso; i ricavi netti di vendita, i proventi incassati e il valore residuo a fine osservazione contribuiscono positivamente. Nei reinvestimenti, provento e acquisto compensati non sono due flussi esterni indipendenti. [KB131664]

**XMoney (X):** prevedere calcolo money-weighted (XIRR), TWR come metrica distinta e rendimento semplice. Gestire con risultato esplicito assenza di radici, radici multiple, periodi nulli, valori mancanti e flussi esterni. Per il portafoglio complessivo, acquisti e vendite interne non vanno conteggiati come apporti dell'utente.

## 6. Report, navigazione e test

| ID | Report proposto (X) | Dimensioni/filtri |
|---|---|---|
| REP-001 | Saldo conto e storico | conto, valuta, periodo |
| REP-002 | Movimenti | conto, categoria, beneficiario, periodo |
| REP-003 | Patrimonio netto | data, conti inclusi, valuta |
| REP-004 | Posizioni e valore corrente | deposito, titolo, valuta, data |
| REP-005 | Storico prezzo singolo strumento | mercato, periodo, frequenza |
| REP-006 | Valore storico portafoglio | data, conto, valuta base |
| REP-007 | Proventi / guadagni | titolo, conto, periodo, metodo |
| REP-008 | Rendimento e confronto | periodo, benchmark, metodologia |

![Catalogo completo dei report Money Plus](images/moneyplus-report-detail.jpg)

*Figura 24 — Catalogo dei report Money Plus Deluxe [TEK]; vedere anche le figure 23, 25 e 26 nell’atlante.*

Il catalogo consente di confermare l'esistenza di report distinti per andamento saldo, composizione e rendimento degli investimenti, storico prezzi, operazioni, obbligazioni e patrimonio. Per il dettaglio vedere [approfondimenti](functional-addendum.md#3-report-patrimonio-e-investimenti).

I report devono esporre metodologia, filtri, timestamp e stato di completezza; consentire drill-down alle operazioni sorgente.

### Test di accettazione prioritari (proposti, non eseguiti)

| ID | Scenario | Risultato atteso |
|---|---|---|
| T01 | Saldo iniziale 1000, uscita 120, entrata 300 | saldo 1180 |
| T02 | Trasferimento 200 tra due conti | totale invariato, operazioni collegate |
| T03 | Ripartizione 80+40 | registrazione totale 120 |
| T04 | Estratto con saldo diverso di 10 | differenza esplicita, no chiusura silenziosa |
| T05 | 10 azioni a 20, quotazione 24 | valore 240, gain 40 senza costi |
| T06 | Prezzo valido 20 al giorno 1, 24 al giorno 3 | giorno 2: 20 se politica ultimo prezzo, con indicazione data |
| T07 | Vendita di metà di un lotto | costo e posizione residua coerenti |
| T08 | Split 2:1, prezzo proporzionalmente dimezzato | quantità doppia; valore e costo totale invariati, salvo altri eventi |
| T09 | Dividendo reinvestito | nessun doppio conteggio dei flussi esterni |
| T10 | Quota mancante / servizio non disponibile | stato incompleto o obsoleto, non zero implicito |
| T11 | Acquisto in USD, report EUR | cambio storico applicato coerentemente |
| T12 | Versamento sul deposito senza guadagni | cresce il valore ma non il rendimento dovuto al mercato |

## 7. Modello concettuale e collegamento al database

Questo è un modello da verificare con lo schema effettivo del database migrato nel Task 001, non un mapping fisico già effettuato.

| Entità proposta | Relazioni principali |
|---|---|
| Account | Movimenti monetari, depositi e liquidità |
| CashTransaction | Conto, beneficiario e suddivisioni |
| TransactionSplit | Movimento e categoria |
| Instrument | Listing di mercato e operazioni |
| InvestmentTransaction | Conto, strumento, lotti |
| PriceObservation | Listing, data, valuta, provider |
| FXRate | Coppia valutaria, data, provider |
| ReconciliationSession | Conto, periodo, movimenti confermati |

Verificare la presenza di entità e vincoli per trasferimenti, operazioni societarie, lotti e assegnazioni di vendita. Non adottare nomi di tabelle ipotetici come se fossero verificati.

Proposte tecniche: denaro non in floating point; quantità e prezzi con precisione decimale; transazioni SQLite atomiche per operazioni collegate; date di registrazione, regolamento e prezzo distinte; fonti di mercato con timestamp; test sintetici separati dai dati reali.

## 8. Matrice di copertura aggiornata

| ID | Funzione | Evidenza | Fonte | Figura |
|---|---|---|---|---|
| ACC-001 | Configurazione | A/B | H07 | 2 |
| ACC-002 | Lista conti | B | SP, SP07 | 3, 9, 10, 16 |
| TRX-001 | Registro essenziale | A/B | M06, ND | 4 |
| TRX-002 | Registro avanzato | A/B | M06, REG | 5 |
| TRX-003 | Split/categorie | A | M06 | 5 (azione) |
| TRX-004 | Trasferimenti | A | KB80453 | — |
| REC-001 | Riconciliazione | A | KB76422 | — |
| ACC-003 | Importazione/matching | A/B | H07, SP07 | 2, 11–16 |
| INV-001 | Sezione investimenti | B | SP, SP07 | 6, 17 |
| PFM-001 | Portfolio Manager | A/B | M06, FTMS, OBS, SP07, PCW07 | 7, 8, 18, 19 |
| SEC-001 | Anagrafica titoli | A/X | M06 | 7, 8 |
| INV-002 | Operazioni e corporate actions | A/C | M06, AM | — |
| PRC-001 | Quotazioni / storico | A/B | M06, KB191537, W05, GAIH | 20, 48, 49 |
| VAL-001 | Valutazione a una data | A, Money 2002 | KB316904 | — |
| PER-001 | Gain / % gain | A, edizioni dichiarate | KB181754 | 8 |
| PER-002 | Annualized return | A | KB131664 | 7, 8 (riepilogo, non formula) |
| REP-001–008 | Catalogo report, requisiti XMoney | B/X | SP, SP07, TEK | 23–26, 48 |
| BIL-001–002 | Ricorrenze e flussi di cassa | B/X | SP07, PCW07 | 27–30, 37 |
| BUD-001 | Budget | B/X | SP07, SP, PCW07 | 31–34, 46 |

## 9. Lacune e prossime attività

- Recuperare la copia legittima locale del manuale/Help Microsoft Money, se disponibile all'utente, con figure originali 6-2 (split), 6-5 (riconciliazione), 12-3 (colonne portfolio), 12-6 (storico prezzo, già corroborato dalla figura 48 di altra fonte) e 12-8 (portfolio review). Il download diretto del manuale dal mirror non è riuscito, ma il testo è stato consultato via indice web.
- Recuperare schermate leggibili del modulo di registrazione di acquisti, vendite, cedole, dividendi, della modifica manuale dello storico, della riconciliazione e del grafico del valore del portafoglio personale (distinto dal grafico prezzi, ora disponibile). Le immagini assenti non sono state ricostruite.
- Verificare il funzionamento nell'edizione da cui proviene il file Money.
- Risolvere il mapping fisico sulla base del database SQLite esportato.
- Definire convenzioni obbligazionarie, cambio, storico mancante, costi e lotti; distinguere contabilità e fiscalità.
- Valutare i provider finanziari per titoli italiani ed europei e scarico dello storico mediante un task specifico.
- Trasformare i requisiti X in specifiche confermate dall'utente, poi implementarli per incrementi testabili.

## 10. Fonti e provenienza

Consultazione: 25/12/2026. Le copie della KB sono mirror di articoli Microsoft, non supporto corrente. Le fonti secondarie non attestano da sole una particolare edizione o un algoritmo interno.

| ID | Fonte | Riferimento |
|---|---|---|
| M06 | [Microsoft Money 2006 User's Guide (mirror Manualzz)][M06] | capp. 4–6, 12–13; testo indicizzato |
| H07 | [Huntington, Money 2007 Getting Started Guide][H07] | PDF pp. 1–4; immagini 1–2 |
| KB76422 | [Microsoft KB76422][KB76422] | riconciliazione |
| KB80453 | [Microsoft KB80453][KB80453] | trasferimenti e budget nelle versioni elencate |
| KB131664 | [Microsoft KB131664][KB131664] | IRR |
| KB181754 | [Microsoft KB181754][KB181754] | Gain / Percent Gain |
| KB316904 | [Microsoft KB316904][KB316904] | storico valore portafoglio Money 2002 |
| KB191537 | [Microsoft KB191537][KB191537] | conservazione dello storico |
| FTMS | [FTMS, Computing Basics, slide 39][FTMS] | screenshot Portfolio Manager |
| OBS | [Mario Delgado, tutorial OFX per Money Sunset][OBS] | screenshot Portfolio Manager |
| SP | [Softpedia, Money Plus Sunset Home & Business][SP] | Account List e Investing Home |
| ND | [NeverDieMedia, Microsoft Money 2005 Standard][ND] | screenshot Essential Register |
| REG | [Pagina che mostra il registro avanzato][REG] | immagine secondaria; versione da verificare |
| AM | [Ameridan, corporate actions in Microsoft Money][AM] | guida indipendente su split, fusioni e scissioni |
| GAI | [Gaier Software, MSMoneyQuotes][GAI] | testimonianza tecnica di un ex sviluppatore Money, non prova del supporto attuale dei servizi originari |

| SP07 | [Softpedia, Money 2007, recensione del 2006][SP07] | galleria storica di 35 immagini, selezione di 21 |
| PCW07 | [PC Watch, Money Plus giapponese][PCW07] | materiale lancio 27/09/2007 |
| TEK | [Tekgia, Money Plus Deluxe][TEK] | schermate report e descrizione commerciale |
| W05 | [Peter Weverka, The Everyday Internet All-in-One Desk Reference for Dummies][W05] | p. 391, figura 2-4, PDF p. 418 |
| GAIH | [Gaier Software, Details and Help][GAIH] | documentazione del tool di terzi e menu Money |
| GR00 | [Discussione Money 2000][GR00] | confronto fra prezzi e indici; evidenza secondaria |
| GR22 | [Discussione 2022, Price history][GR22] | grafico con indicatori di acquisto; solo link, contiene dati di terzi |

Per ogni asset locale vedere anche image-sources.tsv, che registra origine, dimensioni e SHA-256. Tutti gli screenshot sono stati controllati visivamente; nessuno è generato. Alcune immagini hanno risoluzione datata e provengono da fonti secondarie.

[M06]: https://manualzz.com/doc/4142067/microsoft-2006-money-user-s-guide
[H07]: https://www.huntington.com/-/media/pdf/Getting_Started_Guide_Money2007.pdf
[KB76422]: https://ftp.zx.net.nz/pub/archive/ftp.microsoft.com/MISC/KB/en-us/76/422.HTM
[KB80453]: https://www.betaarchive.com/wiki/index.php?title=Microsoft_KB_Archive%2F80453
[KB131664]: https://ftp.zx.net.nz/pub/archive/ftp.microsoft.com/MISC/KB/en-us/131/664.HTM
[KB181754]: https://www.betaarchive.com/wiki/index.php/Microsoft_KB_Archive/181754
[KB316904]: https://www.betaarchive.com/wiki/index.php/Microsoft_KB_Archive/316904
[KB191537]: https://www.betaarchive.com/wiki/index.php/Microsoft_KB_Archive/191537
[FTMS]: https://www.ftms.edu.my/v2/wp-content/uploads/2019/02/csca0101_ch07.pdf#page=39
[OBS]: https://observablehq.com/@mariodelgadosr/microsoft-money-sunset-edition-open-file-exchange-ofx-file
[SP]: https://www.softpedia.com/get/Office-tools/Office-suites/Microsoft-Money-v.shtml
[ND]: https://www.neverdiemedia.com/products/microsoft-money-2005-standard
[REG]: https://lasopano925.weebly.com/microsoft-money-2005-update.html
[AM]: https://microsoftmoneyoffline.wordpress.com/how-to-record-stock-splits-mergers-and-spinoffs/
[GAI]: https://gaiersoftware.com/Money

[SP07]: https://www.softpedia.com/reviews/windows/Microsoft-Money-30569.shtml
[PCW07]: https://pc.watch.impress.co.jp/docs/2007/0927/ms.htm
[TEK]: https://www.tekgia.com/discounts-for-charities/267-microsoft-money-plus-deluxe.html
[W05]: https://nnty.fun/downloads/books/Gentoomen%20Library/Misc/The%20Everyday%20Internet%20All-in-One%20Desk%20Reference%20for%20Dummies.pdf#page=418
[GAIH]: https://gaiersoftware.com/Money/DetailsAndHelp
[GR00]: https://groups.google.com/g/microsoft.public.uk.money/c/PYddtw_eJiA
[GR22]: https://groups.google.com/g/microsoft-money/c/aqvLrHy3TBA/m/0-nNsnsqAwAJ
