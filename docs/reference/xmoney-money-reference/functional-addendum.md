# Approfondimento funzionale — Microsoft Money / XMoney v2.0

Data: 25 dicembre 2026. Complemento alla [guida](microsoft-money-guide.md) e all'[atlante visuale](visual-catalog.md).
**B:** comportamento osservato nelle schermate; **C:** fonte secondaria, non specifica interna; **X:** requisito XMoney proposto, non implementato. I riferimenti alle figure sono quelli delle due guide. Questa analisi non è un duplicato della documentazione Microsoft.

## 1. Conti, registro e importazione

Le figure 9–16 confermano la gestione distinta di conti, preferenze, istituti e abbinamento con conti esistenti. Nel software 2007 l'utente poteva predisporre frequenza e intervallo dell'aggiornamento; la scelta di non tracciare un conto era esplicita [H07]. Le impostazioni della figura 11 mostrano anche un intervallo temporale di ricerca per l'abbinamento delle transazioni e regole di accettazione (B). Non costituiscono una specifica dell'algoritmo proprietario.

### Flusso da implementare (X)

1. Acquisire il file o la risposta dell'adattatore, identificarne origine e conto.
2. Presentare l'anteprima e suggerire l'associazione ai conti locali.
3. Identificare duplicati certi, possibili corrispondenze e nuove operazioni. Usare identificativo esterno quando affidabile; altrimenti confrontare data, importo, valuta e causale senza cancellare automaticamente movimenti omonimi.
4. Permettere conferma, esclusione, modifica o abbinamento a una transazione prevista già registrata.
5. Concludere atomicamente e conservare un riepilogo dell'importazione ripetibile.

| ID test | Caso | Esito |
|---|---|---|
| I01 | Stesso estratto importato due volte | Nessun doppione |
| I02 | Due spese distinte con stessa data, importo e causale | Non fonderle automaticamente |
| I03 | Movimento manuale corrispondente a quello appena importato | Conferma abbinamento e preservazione delle categorie |
| I04 | Conto non ancora presente | Creazione, associazione o esclusione a scelta dell'utente |
| I05 | Transazione importata non ancora verificata sul conto | Stato importato distinto da riconciliato |
| I06 | Errore di parsing o rollback | Registro invariato e diagnostica esplicita |

Il materiale commerciale Money Plus Deluxe [TEK] riferisce compatibilità QIF/OFX, allegati documentali, backup, archiviazione e ripristino (C). La priorità immediata è leggere e validare il database SQLite migrato; i formati esterni sono uno sviluppo successivo. Non assumere che il file SQLite riproduca tutte le informazioni dell'MNY.

### Riconciliazione e correzioni

L'articolo Microsoft KB76422 descrive il confronto fra dati del registro e dell'estratto conto, inclusi saldo iniziale/finale e operazioni selezionate. La finestra originale non è stata recuperata in questa ricerca. XMoney dovrebbe mantenere una sessione verificabile con saldo di inizio, fine, differenza, operazioni selezionate, autore/data e correzioni esplicite; scritture importate e riconciliate sono stati ortogonali. Per le operazioni suddivise, il totale del movimento entra una sola volta nel saldo, le quote partecipano ai report. Non applicare le opzioni storiche di Money che modificano automaticamente lo stato riconciliato senza una decisione dell'utente.

## 2. Titoli: portafoglio, prezzi e confronti

### 2.1 Portfolio Manager e watchlist (figure 7–8, 17–19)

La schermata Money 2007 con il Portfolio Manager (fig. 18) separa gruppi dei conti, titoli/indici osservati, subtotali e totale. L'azione contestuale collega i report del portafoglio e delle transazioni. Si vedono valori, quantità, prezzo e indicazione di ritardo delle quotazioni. Money Plus giapponese mostra un esempio popolato (fig. 19). Non attribuire a una specifica edizione americana le etichette giapponesi non verificate.

Per XMoney, separare:

- **strumento e listing**: identificazione, mercato, valuta;
- **conto investimento**: contenitore delle posizioni e della liquidità;
- **posizione**: quantità detenuta alla data, valore di mercato e costo residuo;
- **operazione**: modifica di quantità, liquidità, reddito o costo;
- **watchlist**: osservazione a quantità zero o senza posizione, esclusa dal valore personale;
- **quotazione**: osservazione temporale di prezzo e provenienza.

Viste: per deposito, per tipo di strumento, per singolo titolo, aggregate trasversalmente; filtri e data di riferimento condivisi. I totali devono potersi riconciliare coi dettagli.

### 2.2 Quotazioni e storico (figure 20, 48, 49)

L'evidenza visiva più rilevante è la figura 48: il prezzo di un fondo viene confrontato, in percentuale, con un altro investimento e un indice. Le tre curve sono rappresentate su una base comparabile. La figura 49 mostra scelte di aggiornamento automatico e manuale. La figura 20 è invece un servizio web MSN che affianca prezzi e volumi, non un report contabile.

**Proposta XMoney:** tre livelli distinti di analisi:

| Vista | Asse Y / significato | Input |
|---|---|---|
| Storico prezzo | prezzo per unità, valuta del mercato | osservazioni |
| Confronto prezzi | variazione % rispetto a data base comune | osservazioni di più listing/indici |
| Storico posizione | valore della quantità detenuta a ciascuna data | operazioni, prezzi, FX |
| Valore portafoglio | posizioni + liquidità, valuta del report | tutti i conti inclusi |
| Rendimento del portafoglio | percentuale, con metodo esplicito | flussi, prezzi, FX, valori |

Per il confronto semplice, una normalizzazione proposta è 100 × (prezzo alla data / prezzo base − 1). Specificare come allineare calendari e dati mancanti, e se le serie sono grezze, rettificate, price-return o total-return. Non interpolare in modo fuorviante. Non usare dati futuri per colmare dati mancanti. Un acquisto o un versamento non è una crescita causata dal mercato.

Un thread storico [GR00] testimonia il confronto con indici già in Money 2000. Un secondo thread [GR22] mostra in alcune versioni anche marcatori di operazioni sul grafico: l'immagine è raggiungibile alla fonte ma non inclusa nello ZIP, perché contiene informazioni finanziarie di un utente reale. Non assumere universalità di quel comportamento; per XMoney si propone un'opzione con marker di acquisto, vendita, dividendo e corporate action collegati alla transazione.

La guida del tool di terzi MSMoneyQuotes [GAIH] descrive la validazione di prezzo e data/ora della rilevazione e l'aggiornamento per simbolo/data. È un riferimento sul workflow, non il contratto di un provider moderno.

### 2.3 Contratto funzionale del provider (X)

Separare modulo dominio, adattatori di mercato e persistenza. Operazioni minime:
- ricerca strumento;
- aggiornamento ultima quotazione;
- download storico per intervallo;
- acquisizione cambio;
- import manuale e risoluzione di conflitti controllata.

Per ogni prezzo conservare data di mercato e acquisizione, tipo (close/ritardato ecc.), valuta, sorgente e qualità; distinguere serie raw e rettificata. Gestire la stessa sessione di negoziazione con aggiornamenti idempotenti. Politica per fonti discordanti esplicita e auditabile. In caso di timeout usare l'ultima osservazione valida, con segnalazione del ritardo; non sostituirla con zero. Prevedere un fornitore fittizio per test senza rete; nessun provider commerciale è stato selezionato.

| ID test | Caso | Risultato atteso |
|---|---|---|
| P01 | Quotazione nota e aggiornamento fallito | Ultimo prezzo conservato, stato obsoleto |
| P02 | Due osservazioni della stessa data da provider diversi | Provenienza conservata, scelta deterministica |
| P03 | Titolo acquistato dopo la data richiesta | Quantità zero prima dell'acquisto |
| P04 | Prezzo successivo alla data di valutazione | Non utilizzato |
| P05 | Mercati con festività differenti | Allineamento esplicito, non look-ahead |
| P06 | Split e rettifica prezzi | Nessun doppio aggiustamento |
| P07 | Indice in watchlist | Escluso dal patrimonio |
| P08 | Prezzo mancante per una posizione | Report incompleto e indicazione della posizione |
| P09 | Due lotti, dividendo e vendita parziale | Quantità, costo, proventi e realizzo separati |
| P10 | Apporto di liquidità senza movimento di prezzo | Aumenta valore, non performance di mercato |

## 3. Report, patrimonio e investimenti

Le figure 23–26 documentano la presenza di report articolati nelle versioni Money Plus e Money 2007. La nomenclatura sottostante è una classificazione funzionale originale in italiano, non la riproduzione integrale del catalogo commerciale.

| Famiglia | Prestazioni osservabili (B) | Proposta XMoney (X) |
|---|---|---|
| Movimenti monetari | entrate/uscite, spese per categoria o beneficiario | filtri, drill-down, confronto periodi |
| Conti e patrimonio | patrimonio netto, storico saldi e dettaglio conti | inclusione/esclusione conti, debiti e FX storico |
| Investimenti | raggruppamento di posizioni per tipo e deposito, attività e rendimenti | valorizzazione a data, costo, guadagni, redditi |
| Mercato | storico dei prezzi | grafico singolo, confronto con benchmark |
| Allocazione | ripartizione degli attivi | per classe, deposito, valuta, strumento |
| Obbligazioni | report di riepilogo e performance | nominale, prezzo percentuale, rateo, scadenza, cedole come requisiti da confermare |
| Debiti | rate e ammortamento | eventuale piano del finanziamento, distinzione capitale/interessi |
| Fiscalità | strumenti riferiti alla legislazione USA | fuori scope iniziale, regole italiane da definire |

Progettare report con gli stessi servizi di dominio del registro e del Portfolio Manager; il totale del report a parità di data, filtri e valuta deve corrispondere al corrispondente valore del portafoglio. Esportazione tabellare e grafici derivano dagli stessi risultati. Per l'andamento nel tempo distinguere i saldi storici ricalcolati dalle snapshot eventualmente importate: documentare quale fonte prevale e segnalare eventuali divergenze.

## 4. Pagamenti ricorrenti e previsione (P1)

Le figure 27–30 mostrano un flusso di creazione, scadenzario, calendario e registrazione nel registro. Nelle figure 35–37 si vedono inoltre proiezioni di lungo periodo e promemoria. Non si può desumere l'algoritmo di calcolo da questi screenshot.

Proposta BIL-001: entità separate per regola di ricorrenza, occorrenza e movimento contabile effettivo. Cambiare l'importo o la data della prossima occorrenza non modifica le precedenti; confermare il pagamento una volta sola. Gestire annuale, mensile, settimanale, data finale e giorni non validi esplicitamente; mostrare mancati pagamenti.

Proposta BIL-002: saldo previsto a partire dal saldo a una data più le entrate/uscite pianificate entro il periodo, senza doppio conteggio di eventi già registrati. Distinguere dato consuntivo, programmato ed eventuale scenario. Consentire selezione dei conti e periodo; mostrare le transazioni che giustificano il grafico.

## 5. Punti da validare sul database SQLite del progetto

| Priorità | Dato da identificare | Controllo |
|---|---|---|
| P0 | Conti, saldo apertura, stato | confrontare saldi calcolati con valori esportati |
| P0 | Movimenti, split, categorie, trasferimenti | cardinalità, importi con segno e vincoli |
| P0 | Investimenti, tipo strumento, listing e depositi | chiavi stabili e valute |
| P0 | Acquisto/vendita, commissioni, proventi, split | semantica dei codici enumerati e quantità |
| P0 | Quotazioni storiche, timestamp e valuta | copertura date e duplicati |
| P0 | Lotti e costo storico | disponibilità delle allocazioni; nessun costo inventato |
| P0 | Riconciliazione | distinguere flag, eventuali sessioni e date |
| P1 | Ricorrenze e occorrenze | accertare se sono state esportate |
| P2 | Budget e storico impostazioni | verificare tabelle e relazioni reali |

Nessuna tabella è stata ispezionata in questa attività. Attendere schema e campione anonimizzato o fixture sintetica; non riscrivere il file sorgente prima della verifica del mapping e di un backup. L'interfaccia Angular deve rimanere moderna e originale; usare le schermate esclusivamente come evidenze del comportamento.

## 6. Fonti aggiuntive e lacune

- [SP07 — Softpedia, recensione Money 2007 del 2006](https://www.softpedia.com/reviews/windows/Microsoft-Money-30569.shtml): 35 immagini trovate, incluse solo quelle rilevanti e decodificabili.
- [SP — Money Plus Sunset, Softpedia](https://www.softpedia.com/get/Office-tools/Office-suites/Microsoft-Money-v.shtml): evidenza visiva per l'edizione Home & Business, distinta da Deluxe.
- [PCW07 — PC Watch, Money Plus giapponese](https://pc.watch.impress.co.jp/docs/2007/0927/ms.htm): immagini commerciali di lancio, 27/09/2007.
- [TEK — Money Plus Deluxe](https://www.tekgia.com/discounts-for-charities/267-microsoft-money-plus-deluxe.html): catalogo report e descrizione di funzioni; non fonte normativa o specifica algoritmica.
- [H07 — guida Huntington](https://www.huntington.com/-/media/pdf/Getting_Started_Guide_Money2007.pdf): documentazione sull'abbinamento dei conti e scarico dei movimenti.
- [W05 — Weverka, The Everyday Internet All-in-One Desk Reference for Dummies](https://nnty.fun/downloads/books/Gentoomen%20Library/Misc/The%20Everyday%20Internet%20All-in-One%20Desk%20Reference%20for%20Dummies.pdf#page=418): figura 2-4, p. 391; solo l'immagine rilevante estratta, non il libro.
- [GAIH — Gaier Software, Details and Help](https://gaiersoftware.com/Money/DetailsAndHelp): tool di terzi, workflow di aggiornamento quotazioni e menu Money.
- [GR00 — confronto indici Money 2000](https://groups.google.com/g/microsoft.public.uk.money/c/PYddtw_eJiA) e [GR22 — marcatori nel grafico](https://groups.google.com/g/microsoft-money/c/aqvLrHy3TBA/m/0-nNsnsqAwAJ): fonti secondarie, informazioni di edizione non generalizzabili.
- [Microsoft Money 2006 For Dummies, Google Books](https://books.google.com/books/about/Microsoft_Money_2006_For_Dummies.html?id=TsvtVEswBv0C): riferimento bibliografico ulteriore, non integralmente consultato.
- [Microsoft KB76422](https://ftp.zx.net.nz/pub/archive/ftp.microsoft.com/MISC/KB/en-us/76/422.HTM): procedura di riconciliazione storica. Si vedano gli altri articoli KB nella guida principale.

**Lacune residue:** nessuna immagine verificata del dialogo di riconciliazione, della suddivisione completa, del form di acquisto/vendita/dividendo, della modifica manuale delle quotazioni o dello storico del valore complessivo del portafoglio personale. I primi screenshot della galleria 2007 sono spesso poco popolati: non inferire calcoli interni dalle tabelle vuote. Alcune immagini online non erano recuperabili o erano corrotte; altre erano ridondanti o mostravano pubblicità e servizi esterni obsoleti. Queste sono state escluse. Nessun mockup è stato introdotto.
