# XMoney — Icone delle entità finanziarie

**Versione 1.0 – 26 dicembre 2026**

Pacchetto indipendente e complementare a `xmoney-bank-icons`, con **136 SVG ricolorabili**, destinati a tipi di conto, strumenti di pagamento, investimenti, movimenti, categorizzazione, entità, stati e navigazione.

## Contenuto

| Gruppo | Icone | Esempi |
|---|---:|---|
| account | 13 | Conto corrente, deposito, risparmio, contanti, mutuo, conto titoli |
| payment | 12 | Carta di credito, debito, prepagata, virtuale, bonifico, assegno, ATM |
| investment | 20 | Azione, ETF, obbligazione, BTP, fondo, indice, quotazione, storico |
| transaction | 20 | Entrata, uscita, trasferimento, acquisto, vendita, cedola, dividendo |
| category | 26 | Alimentari, casa, utenze, salute, viaggi, stipendio |
| entity | 20 | Beneficiario, categoria, allegato, budget, scadenzario, riconciliazione |
| status | 10 | Riconciliato, pendente, scaduto, errore, dato obsoleto |
| navigation | 15 | Dashboard, conti, movimenti, report, ricerca, filtri |

Gli asset organizzati per semantica possono condividere il medesimo pittogramma dove opportuno. I 136 file comprendono 119 disegni Material Symbols diversi più 3 pittogrammi originali; alcune forme sono utilizzate in più contesti.

## Stile e licenze

Material Symbols Outlined ufficiali Google (Apache 2.0) per coerenza con Angular Material, integrati da tre pittogrammi originali per carta di debito, prepagata e virtuale. L'originale geometria delle icone Google non è stata modificata; sono stati normalizzati colore e dimensione. Non sono inclusi marchi di circuiti di pagamento, né duplicati dei loghi degli istituti.

- `LICENSE-GOOGLE-APACHE-2.0.txt`: licenza delle icone Google.
- `SOURCES.md`: provenienza, URL e modifiche.
- `registry.json`: identificativi semantici, alias, colori suggeriti, percorsi, hash e fonti.
- `catalog.html`: catalogo locale interattivo con filtri, ricerca, colore, dimensione e tema.
- `examples/angular.md`: esempio di integrazione.
- `icons/<gruppo>/<id>.svg`: asset vettoriali.

Gli SVG Google conservano la viewBox originale, frequentemente 0 -960 960 960; il rendering è normalizzato a 24 × 24. Gli SVG originali sono 0 0 24 24. Tutti sono ricolorabili senza generare file per ogni colore.

## Integrazione con XMoney

Estrarre in `docs/reference/xmoney-entity-icons/` e demandare a Claude Code l'integrazione degli asset nel percorso effettivamente previsto dalla configurazione Angular.

Usare un servizio centralizzato per il registro e un componente XMoneyIcon, distinto da FinancialInstitutionIcon: un logo identifica l'istituto; il pittogramma identifica il tipo di conto, pagamento, titolo o operazione. Si possono mostrare entrambi, ad esempio un logo Poste Italiane e un pittogramma carta prepagata. L'istituto non determina automaticamente il tipo del conto.

Conservare nel dominio l'identificativo del tipo, non il percorso del file SVG. La mappa dei tipi di entità qui presente è una proposta grafica; **non è una mappatura verificata degli enum del database SQLite migrato o del codice effettivo di XMoney**. Analizzare il progetto e collegare gli enum reali nel livello di presentazione. Qualora un valore sia sconosciuto, utilizzare `navigation:generic` e mantenere il testo descrittivo.

Prevedere colore derivato dal tema, colore semantico opzionale e colore personalizzato. Non usare il colore come unico indicatore di stato o tipo. Per carte di credito, debito e prepagate mostrare sempre anche il testo pertinente o un'etichetta accessibile. L'icona non determina la natura contabile del movimento o il calcolo del saldo.

Nessun database o servizio di XMoney è stato modificato.

## Verifiche

Verificati tutti i 136 file SVG e la coerenza con il registro (XML, viewBox, dimensioni, currentColor, hash e assenza di riferimenti a immagini raster/marcatori eseguibili). Verificata graficamente una selezione rappresentativa di 36 icone mediante rendering Inkscape (`preview.png`). In questo ambiente non è stato eseguito il test interattivo del catalogo in browser o il build Angular del progetto utente.
