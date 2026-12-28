# Atlante visuale di Microsoft Money — integrazione v2.0

Schermate autentiche, selezionate per documentare i comportamenti storici, non per replicarne l’interfaccia. Le immagini sono locali, consultabili anche offline. I requisiti XMoney sono proposte da confermare, non una descrizione del codice Microsoft.

Tornare alla [guida funzionale](microsoft-money-guide.md). Origine precisa e hash per ogni immagine: [manifest TSV](image-sources.tsv). Per la documentazione aggiuntiva e limiti delle fonti vedere [approfondimenti](functional-addendum.md).

## Fonti delle nuove immagini

- **SP07** — [Softpedia, Money 2007, recensione e galleria del 2006](https://www.softpedia.com/reviews/windows/Microsoft-Money-30569.shtml)
- **SP** — [Softpedia, Money Plus Sunset Home & Business](https://www.softpedia.com/get/Office-tools/Office-suites/Microsoft-Money-v.shtml)
- **PCW07** — [PC Watch, presentazione Money Plus giapponese, 27/09/2007](https://pc.watch.impress.co.jp/docs/2007/0927/ms.htm)
- **H07** — [Huntington, guida Money 2007](https://www.huntington.com/-/media/pdf/Getting_Started_Guide_Money2007.pdf)
- **TEK** — [Tekgia, Money Plus Deluxe](https://www.tekgia.com/discounts-for-charities/267-microsoft-money-plus-deluxe.html)

## Indice delle aree

- A. Conti, registro e importazione
- B. Investimenti, quotazioni e portafogli
- C. Report, analisi e patrimonio
- D. Ricorrenze, flussi di cassa e pianificazione
- E. Dashboard e preferenze
- F. Moduli secondari e specifici di edizione

## A. Conti, registro e importazione

### Figura 9 — Elenco conti e comandi di gestione

![Elenco conti e comandi di gestione](images/money2007-account-list-menu.png)

**Fonte:** SP07 · [asset originale o PDF](https://news.softpedia.com/images/reviews/large/MsMoney2007_001_Large.png) · 1024 × 768 px.

**Osservazione:** Elenco raggruppato per tipologia con stato di aggiornamento, menu di esportazione/invio e totali.

**Implicazione XMoney:** ACC-002: lista filtrabile, distinzione fra saldo contabile e saldo dell’istituto; esportazione dei dati senza dipendenza dal provider.

### Figura 10 — Impostazioni dei conti

![Impostazioni dei conti](images/money2007-account-settings.png)

**Fonte:** SP07 · [asset originale o PDF](https://news.softpedia.com/images/reviews/large/MsMoney2007_034_Large.png) · 1024 × 768 px.

**Osservazione:** Preferiti, chiusura/riapertura e opzioni di inserimento delle transazioni.

**Implicazione XMoney:** ACC-001/TRX-002: chiusura non distruttiva, configurazione preferenze e regole di inserimento.

### Figura 11 — Impostazioni di importazione e investimenti

![Impostazioni di importazione e investimenti](images/money2007-online-import-settings.png)

**Fonte:** SP07 · [asset originale o PDF](https://news.softpedia.com/images/reviews/large/MsMoney2007_035_Large.png) · 1024 × 768 px.

**Osservazione:** Dialogo delle impostazioni online: finestra temporale del matching, accettazione automatica, trattamento descrizioni, date e stato riconciliato. Sullo sfondo, impostazioni investimenti, incluse opzioni FIFO e conti di trasferimento.

**Implicazione XMoney:** ACC-003: anteprima e criteri espliciti, log delle decisioni; non considerare automaticamente importato sinonimo di riconciliato. INV-002: metodo dei lotti configurabile se confermato.

### Figura 12 — Profondità e frequenza di sincronizzazione

![Profondità e frequenza di sincronizzazione](images/money2007-bank-update-period.jpg)

**Fonte:** H07 · [asset originale o PDF](https://www.huntington.com/-/media/pdf/Getting_Started_Guide_Money2007.pdf) · 345 × 245 px.

**Osservazione:** Guida Huntington, pagina 2: scelta della finestra storica da scaricare e aggiornamento periodico.

**Implicazione XMoney:** ACC-003: import per intervallo, stato ultima sincronizzazione, recupero di periodi mancanti.

### Figura 13 — Gestione servizi per istituto

![Gestione servizi per istituto](images/money2007-bank-services.jpg)

**Fonte:** H07 · [asset originale o PDF](https://www.huntington.com/-/media/pdf/Getting_Started_Guide_Money2007.pdf) · 337 × 225 px.

**Osservazione:** Guida Huntington, pagina 3: tabella degli istituti e relative azioni di servizio.

**Implicazione XMoney:** ACC-003: integrazioni opzionali, stato e diagnostica per istituto.

### Figura 14 — Identificazione di conti preesistenti

![Identificazione di conti preesistenti](images/money2007-bank-identify.jpg)

**Fonte:** H07 · [asset originale o PDF](https://www.huntington.com/-/media/pdf/Getting_Started_Guide_Money2007.pdf) · 351 × 285 px.

**Osservazione:** Guida Huntington, pagina 4: domanda sul fatto che i conti siano già presenti nel file.

**Implicazione XMoney:** ACC-003: distinguere primo import da sincronizzazione di conti esistenti.

### Figura 15 — Abbinamento conti importati

![Abbinamento conti importati](images/money2007-bank-match.jpg)

**Fonte:** H07 · [asset originale o PDF](https://www.huntington.com/-/media/pdf/Getting_Started_Guide_Money2007.pdf) · 337 × 245 px.

**Osservazione:** Guida Huntington, pagina 4: selezione di un conto esistente o scelta di crearne uno/non tracciarlo.

**Implicazione XMoney:** ACC-003: matching con conferma esplicita, ID esterni persistenti, no duplicazione.

### Figura 16 — Elenco conti a seguito dell’importazione

![Elenco conti a seguito dell’importazione](images/money2007-bank-result.jpg)

**Fonte:** H07 · [asset originale o PDF](https://www.huntington.com/-/media/pdf/Getting_Started_Guide_Money2007.pdf) · 325 × 271 px.

**Osservazione:** Guida Huntington, pagina 4: risultato con elenco dei conti e saldi.

**Implicazione XMoney:** ACC-003: verificare gli esiti per singolo conto e mostrare errori e importi.


## B. Investimenti, quotazioni e portafogli

### Figura 17 — Dashboard investimenti e strumenti

![Dashboard investimenti e strumenti](images/money2007-investing-dashboard.png)

**Fonte:** SP07 · [asset originale o PDF](https://news.softpedia.com/images/reviews/large/MsMoney2007_019_Large.png) · 1024 × 768 px.

**Osservazione:** Valore corrente dei conti investimento, data, guadagno dall’apertura; collegamenti agli strumenti. Incorpora anche notizie MSN storiche.

**Implicazione XMoney:** INV-001: riepilogare conti e posizioni, indicare ultimo aggiornamento, mantenere strumenti online separati.

### Figura 18 — Portfolio Manager, indici e menu contestuale

![Portfolio Manager, indici e menu contestuale](images/money2007-portfolio.png)

**Fonte:** SP07 · [asset originale o PDF](https://news.softpedia.com/images/reviews/large/MsMoney2007_020_Large.png) · 1024 × 768 px.

**Osservazione:** Vista standard raggruppata per conto, watchlist con indici, ultima quotazione, quantità, valore e totale; menu per report e storico. Le quotazioni mostrano ritardo.

**Implicazione XMoney:** PFM-001/PRC-001: aggregazioni, watchlist esclusa dai possessi, report di posizione e operazioni, stato e freschezza prezzi.

### Figura 19 — Portafoglio Money Plus (edizione giapponese)

![Portafoglio Money Plus (edizione giapponese)](images/moneyplus-jp-portfolio.jpg)

**Fonte:** PCW07 · [asset originale o PDF](https://pc.watch.impress.co.jp/docs/2007/0927/ms_03.jpg) · 640 × 496 px.

**Osservazione:** Griglia popolata di titoli, gruppi e viste selezionabili; colonne numeriche e indicatori di variazione.

**Implicazione XMoney:** PFM-001: posizioni espandibili, valuta, raggruppamento e liquidità; confermare denominazioni e dettagli delle colonne con il manuale inglese.

### Figura 20 — Grafico di mercato integrato (MSN, Giappone)

![Grafico di mercato integrato (MSN, Giappone)](images/moneyplus-jp-market-chart.jpg)

**Fonte:** PCW07 · [asset originale o PDF](https://pc.watch.impress.co.jp/docs/2007/0927/ms_05.jpg) · 640 × 495 px.

**Osservazione:** Grafico dei prezzi e dei volumi nel servizio web incorporato. Non è il report del valore del portafoglio personale.

**Implicazione XMoney:** PRC-001: tenere distinti prezzo di mercato, volume, eventi e storico della propria posizione. L’integrazione non prova che il servizio originario funzioni oggi.

### Figura 21 — Panoramica di mercato

![Panoramica di mercato](images/money2007-market-overview.png)

**Fonte:** SP07 · [asset originale o PDF](https://news.softpedia.com/images/reviews/large/MsMoney2007_021_Large.png) · 1024 × 768 px.

**Osservazione:** Panoramica MSN con indici, grafici e cambi.

**Implicazione XMoney:** P2: contesto di mercato opzionale; separarlo dai calcoli del patrimonio.

### Figura 22 — Ricerca titoli e quotazioni

![Ricerca titoli e quotazioni](images/money2007-stock-research.png)

**Fonte:** SP07 · [asset originale o PDF](https://news.softpedia.com/images/reviews/large/MsMoney2007_022_Large.png) · 1024 × 768 px.

**Osservazione:** Pagina web storica con accessi a quotazioni, grafici, notizie e ricerca strumenti.

**Implicazione XMoney:** SEC-001: ricerca per ticker, identificativi e mercato; nessuna dipendenza dai servizi MSN.


## C. Report, analisi e patrimonio

### Figura 23 — Catalogo Personal Reports

![Catalogo Personal Reports](images/sunset-report-catalog.png)

**Fonte:** SP · [asset originale o PDF](https://windows-cdn.softpedia.com/screenshots/Microsoft-Money-v_4.png) · 917 × 782 px.

**Osservazione:** Catalogo completo suddiviso per entrate/spese, patrimonio/debiti, investimenti, redditi fiscali e confronto temporale.

**Implicazione XMoney:** REP-001–008: report riutilizzabili con filtri, drill-down, esportazione e consistenza con il registro.

### Figura 24 — Dettaglio catalogo report Money Plus Deluxe

![Dettaglio catalogo report Money Plus Deluxe](images/moneyplus-report-detail.jpg)

**Fonte:** TEK · [asset originale o PDF](https://www.tekgia.com/img/cms/money_reports.jpg) · 617 × 625 px.

**Osservazione:** Il ritaglio permette di leggere le categorie di report: storico prezzo, storico saldo, valore e performance per tipo e deposito, attività di investimento, asset allocation e obbligazioni.

**Implicazione XMoney:** REP-001–008: distinzione fra report contabili, di mercato e di performance; estensione obbligazionaria da specificare.

### Figura 25 — Selezione dei report e modalità essenziale

![Selezione dei report e modalità essenziale](images/money2007-report-selection.png)

**Fonte:** SP07 · [asset originale o PDF](https://news.softpedia.com/images/reviews/large/MsMoney2007_013_Large.png) · 1024 × 768 px.

**Osservazione:** Menu dei report e catalogo semplificato, con confronto delle spese, patrimonio, debito e valore per tipo di investimento.

**Implicazione XMoney:** REP-001–008: distinguere report sintetici e dettagliati; riusare i medesimi dati.

### Figura 26 — Grafico delle spese e monitoraggio budget

![Grafico delle spese e monitoraggio budget](images/moneyplus-spending-chart.jpg)

**Fonte:** TEK · [asset originale o PDF](https://www.tekgia.com/img/cms/money_spending_report.jpg) · 475 × 543 px.

**Osservazione:** Distribuzione per categoria e barre di controllo delle spese del mese.

**Implicazione XMoney:** REP-002/P2: filtri, drill-down e confronto con budget; i trasferimenti non sono spesa esterna.


## D. Ricorrenze, flussi di cassa e pianificazione

### Figura 27 — Previsione flussi di cassa

![Previsione flussi di cassa](images/money2007-cash-flow.png)

**Fonte:** SP07 · [asset originale o PDF](https://news.softpedia.com/images/reviews/large/MsMoney2007_004_Large.png) · 1024 × 768 px.

**Osservazione:** Selezione del conto e intervallo temporale, grafico del saldo previsto e tabella delle transazioni previste.

**Implicazione XMoney:** P1/BIL-002: distinguere saldo registrato da proiezione; scenari e ricorrenze non alterano il saldo effettivo.

### Figura 28 — Creazione di pagamento ricorrente

![Creazione di pagamento ricorrente](images/money2007-recurring-bill.png)

**Fonte:** SP07 · [asset originale o PDF](https://news.softpedia.com/images/reviews/large/MsMoney2007_009_Large.png) · 1024 × 768 px.

**Osservazione:** Modulo per beneficiario, conto, importo, scadenza, ricorrenza e categoria.

**Implicazione XMoney:** P1/BIL-001: template, frequenza, prossima data, fine ricorrenza e modifica di una singola occorrenza.

### Figura 29 — Scadenzario e registrazione del pagamento

![Scadenzario e registrazione del pagamento](images/money2007-bill-payment.png)

**Fonte:** SP07 · [asset originale o PDF](https://news.softpedia.com/images/reviews/large/MsMoney2007_010_Large.png) · 1024 × 768 px.

**Osservazione:** Elenco delle ricorrenze e dialogo per registrare il pagamento effettivo nel registro.

**Implicazione XMoney:** P1/BIL-001: conferma crea una sola transazione, conservare link alla ricorrenza; evitare duplicati al successivo import.

### Figura 30 — Calendario di pagamenti e depositi

![Calendario di pagamenti e depositi](images/money2007-bill-calendar.png)

**Fonte:** SP07 · [asset originale o PDF](https://news.softpedia.com/images/reviews/large/MsMoney2007_011_Large.png) · 1024 × 768 px.

**Osservazione:** Vista mensile e dettaglio delle operazioni pianificate per giorno.

**Implicazione XMoney:** P1/BIL-001: calendario, lista, scadenze arretrate e stati.

### Figura 31 — Avvio budget risparmi e spese

![Avvio budget risparmi e spese](images/money2007-budget-intro.png)

**Fonte:** SP07 · [asset originale o PDF](https://news.softpedia.com/images/reviews/large/MsMoney2007_014_Large.png) · 1024 × 768 px.

**Osservazione:** Wizard con categorie di spesa e risparmio.

**Implicazione XMoney:** P2: piano di budget separato da contabilità effettiva.

### Figura 32 — Stima del reddito

![Stima del reddito](images/money2007-budget-income.png)

**Fonte:** SP07 · [asset originale o PDF](https://news.softpedia.com/images/reviews/large/MsMoney2007_015_Large.png) · 1024 × 768 px.

**Osservazione:** Passaggio del wizard che richiede stima del reddito lordo.

**Implicazione XMoney:** P2: definire in modo esplicito base netta/lorda senza replicare ipotesi fiscali USA.

### Figura 33 — Budget operativo mensile

![Budget operativo mensile](images/money2007-working-budget.png)

**Fonte:** SP07 · [asset originale o PDF](https://news.softpedia.com/images/reviews/large/MsMoney2007_017_Large.png) · 1024 × 768 px.

**Osservazione:** Tabella di importi previsti, reali e scostamenti per gruppo/categoria.

**Implicazione XMoney:** P2: per ogni periodo conservare versioni del piano e differenze rispetto ai movimenti registrati.

### Figura 34 — Controllo spese per categoria

![Controllo spese per categoria](images/money2007-spending-tracker.png)

**Fonte:** SP07 · [asset originale o PDF](https://news.softpedia.com/images/reviews/large/MsMoney2007_018_Large.png) · 1024 × 768 px.

**Osservazione:** Barre di avanzamento per voci selezionate e mese corrente.

**Implicazione XMoney:** P2: soglie e selezione delle categorie, coerenti con i report.

### Figura 35 — Pianificazione di lungo periodo

![Pianificazione di lungo periodo](images/money2007-lifetime-planner.png)

**Fonte:** SP07 · [asset originale o PDF](https://news.softpedia.com/images/reviews/large/MsMoney2007_025_Large.png) · 1024 × 768 px.

**Osservazione:** Confronto fra scenario corrente e baseline con proiezione grafica pluriennale.

**Implicazione XMoney:** P2: simulazione isolata dal registro e ipotesi dichiarate.

### Figura 36 — Pianificazione di lungo periodo in Money Plus

![Pianificazione di lungo periodo in Money Plus](images/moneyplus-jp-life-plan.jpg)

**Fonte:** PCW07 · [asset originale o PDF](https://pc.watch.impress.co.jp/docs/2007/0927/ms_04.jpg) · 640 × 496 px.

**Osservazione:** Grafico temporale di previsione nell’edizione giapponese.

**Implicazione XMoney:** P2: orizzonte pluriennale e risultati riproducibili, non previsioni certe.

### Figura 37 — Promemoria di prossimi pagamenti

![Promemoria di prossimi pagamenti](images/moneyplus-jp-insights.jpg)

**Fonte:** PCW07 · [asset originale o PDF](https://pc.watch.impress.co.jp/docs/2007/0927/ms_06.jpg) · 551 × 288 px.

**Osservazione:** Popup di Insights con data, beneficiario e importo dei pagamenti futuri, materiale di lancio.

**Implicazione XMoney:** P1: notifiche opzionali, data di scadenza e importi; aprire il dettaglio nell’app.


## E. Dashboard e preferenze

### Figura 38 — Personalizzazione della home

![Personalizzazione della home](images/money2007-home-customization.png)

**Fonte:** SP07 · [asset originale o PDF](https://news.softpedia.com/images/reviews/large/MsMoney2007_002_Large.png) · 1024 × 768 px.

**Osservazione:** Elementi aggiungibili/rimuovibili e disposizione su due colonne.

**Implicazione XMoney:** P1: dashboard personale con preferenze salvate, senza riprodurre il layout legacy.

### Figura 39 — Dashboard Money Plus Sunset

![Dashboard Money Plus Sunset](images/sunset-dashboard.png)

**Fonte:** SP · [asset originale o PDF](https://windows-cdn.softpedia.com/screenshots/Microsoft-Money-v_1.png) · 914 × 783 px.

**Osservazione:** My Money con selezione attività, conti preferiti, promemoria e grafico.

**Implicazione XMoney:** P1: collegamenti diretti alle operazioni principali e stato dei conti.

### Figura 40 — Dashboard Money Plus in giapponese

![Dashboard Money Plus in giapponese](images/moneyplus-jp-dashboard.jpg)

**Fonte:** PCW07 · [asset originale o PDF](https://pc.watch.impress.co.jp/docs/2007/0927/ms_02.jpg) · 640 × 512 px.

**Osservazione:** Conti, riepiloghi, controllo spese e grafici nella schermata iniziale.

**Implicazione XMoney:** P1: modularità, formattazione locale e valuta configurabile.

### Figura 41 — Centro notifiche

![Centro notifiche](images/money2007-alerts.png)

**Fonte:** SP07 · [asset originale o PDF](https://news.softpedia.com/images/reviews/large/MsMoney2007_032_Large.png) · 1024 × 768 px.

**Osservazione:** Distinzione di avvisi storici MSN e avvisi personalizzati Advisor FYI.

**Implicazione XMoney:** P1/P2: regole interne per scadenze e anomalie; notifiche di mercato opzionali.

### Figura 42 — Indice delle impostazioni

![Indice delle impostazioni](images/money2007-settings.png)

**Fonte:** SP07 · [asset originale o PDF](https://news.softpedia.com/images/reviews/large/MsMoney2007_033_Large.png) · 1024 × 768 px.

**Osservazione:** Categorie di configurazione di conti, avvisi, backup, fatture e budget.

**Implicazione XMoney:** Preferenze utente, impostazioni del file e integrazioni separate.

### Figura 43 — Impostazioni Money Plus Sunset

![Impostazioni Money Plus Sunset](images/sunset-settings.png)

**Fonte:** SP · [asset originale o PDF](https://windows-cdn.softpedia.com/screenshots/Microsoft-Money-v_10.png) · 917 × 783 px.

**Osservazione:** Elenco di impostazioni nell’edizione Sunset, comprese account, avvisi, backup e fatture.

**Implicazione XMoney:** Separare backup/ripristino, configurazione di sistema e parametri di calcolo.


## F. Moduli secondari e specifici di edizione

### Figura 44 — Gestione del credito

![Gestione del credito](images/money2007-credit-center.png)

**Fonte:** SP07 · [asset originale o PDF](https://news.softpedia.com/images/reviews/large/MsMoney2007_008_Large.png) · 1024 × 768 px.

**Osservazione:** Strumenti di analisi del credito e simulazioni, con servizi esterni statunitensi.

**Implicazione XMoney:** P2: eventuale gestione debiti separata da servizi regionali non richiesti.

### Figura 45 — Fatture e crediti commerciali

![Fatture e crediti commerciali](images/sunset-accounts-receivable.png)

**Fonte:** SP · [asset originale o PDF](https://windows-cdn.softpedia.com/screenshots/Microsoft-Money-v_2.png) · 914 × 783 px.

**Osservazione:** Lista fatture e azioni dell’edizione Home & Business.

**Implicazione XMoney:** Fuori P0: non attribuire questa funzione a tutte le edizioni Money.

### Figura 46 — Scelta del tipo di budget

![Scelta del tipo di budget](images/sunset-budget-wizard.png)

**Fonte:** SP · [asset originale o PDF](https://windows-cdn.softpedia.com/screenshots/Microsoft-Money-v_5.png) · 916 × 783 px.

**Osservazione:** Wizard Sunset per scegliere il tipo di pianificazione.

**Implicazione XMoney:** P2: consentire un modello semplice prima di funzionalità evolute.

### Figura 47 — Sezione fiscale USA

![Sezione fiscale USA](images/sunset-tax-home.png)

**Fonte:** SP · [asset originale o PDF](https://windows-cdn.softpedia.com/screenshots/Microsoft-Money-v_7.png) · 912 × 781 px.

**Osservazione:** Homepage con strumenti fiscali e Advisor FYI.

**Implicazione XMoney:** Fuori P0: nessuna replica delle regole statunitensi; fiscalità italiana da progettare separatamente.


## G. Storico quotazioni e update prezzi (P0)

### Figura 48 — Confronto storico fra titolo, investimento e indice

![Confronto storico fra titolo, investimento e indice](images/money-price-history-comparison.png)

**Fonte:** W05 · [asset originale o PDF](https://nnty.fun/downloads/books/Gentoomen%20Library/Misc/The%20Everyday%20Internet%20All-in-One%20Desk%20Reference%20for%20Dummies.pdf#page=418) · 522 × 346 px.

**Osservazione:** Figura 2-4, pagina stampata 391, PDF 418, in The Everyday Internet All-in-One Desk Reference for Dummies, Peter Weverka (2005). Riproduzione didattica in scala di grigi. Grafico percentuale normalizzato nel periodo con due selettori di confronto. L’edizione esatta di Money non è indicata nella figura.

**Implicazione XMoney:** PRC-001 / REP-008: serie di prezzo e confronto normalizzato con titolo o indice; indicare base, date, valute e trattamento dei dividendi. Non confondere variazione del prezzo con rendimento totale.

### Figura 49 — Menu originale aggiornamento prezzi

![Menu originale aggiornamento prezzi](images/money-update-prices-menu.png)

**Fonte:** GAIH · [asset originale o PDF](https://gaiersoftware.com/images/MoneyPickQuotes.png) · 419 × 127 px.

**Osservazione:** Ritaglio del menu Update prices pubblicato nella guida di MSMoneyQuotes, annotato con riquadri rossi dall’autore. Si distinguono aggiornamento immediato, manuale, selezione delle quotazioni e aggiornamento automatico. Non è prova della disponibilità odierna del servizio Microsoft.

**Implicazione XMoney:** PRC-001: aggiornare uno o più mercati, inserire prezzi manuali, abilitare/disabilitare strumenti, aggiornamenti periodici secondo licenza e orari di mercato.

