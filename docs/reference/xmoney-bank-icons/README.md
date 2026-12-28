# XMoney — icone degli istituti finanziari

Pacchetto v1.0, 26 dicembre 2026. **23 istituti e marchi**, inclusi Poste Italiane, BancoPosta, Postepay, banche, broker e un marchio storico.

- `original/`: 24 loghi SVG, tra cui la variante quadrata PT di Poste Italiane.
- `monochrome/`: 24 adattamenti SVG in nero, utilizzabili come maschere alpha per la colorazione dinamica.
- `compact/`: 23 monogrammi originali generici, più un pittogramma bancario di fallback. Non sono loghi ufficiali.
- `registry.json`: anagrafica, alias, tipo, percorso, provenienza e indicazione sui diritti.
- `catalog.html`: aprire in un browser per consultare le icone e provare colori e temi, anche offline.
- `SOURCES.md`: URL, provenienza, licenze dichiarate dalle fonti e hash.
- `examples/angular.md`: esempio di integrazione.

## Integrazione

Copia la cartella in `frontend/src/assets/banks/` oppure nella cartella degli asset effettivamente prevista dalla configurazione Angular esistente (ad esempio `public/banks/`). I percorsi del registro sono relativi alla cartella degli asset. Utilizzare un componente centralizzato AccountInstitutionIcon con tre modalità: originale, monocromatica, compatta.

Per visualizzare un logo originale usare un elemento img; per colorare un asset monocromatico usare CSS mask e background-color. All'interno di un elemento img, currentColor non eredita il colore CSS esterno: non modificare gli asset al volo con innerHTML. Si consiglia di usare esclusivamente URL risolte dal catalogo locale, non SVG arbitrari inseriti dall'utente.

## Note importanti

- Gli SVG sono tracciati vettoriali (non PNG inseriti in SVG); i file sono normalizzati, non necessariamente copie byte per byte dei sorgenti.
- Alcuni marchi sono prevalentemente wordmark orizzontali: scegliere il monogramma generico compatto nelle liste dense. Poste Italiane ha anche il simbolo PT, riproduzione vettoriale attribuita sul sito Wikimedia.
- BancoPosta è estratto in forma vettoriale da un PDF istituzionale; lo sfondo giallo del PDF non è stato incluso.
- Le varianti monocromatiche sono adattamenti tecnici, non marchi ufficiali. Prima di pubblicare o distribuire XMoney verificare i diritti d'uso e modifica di ciascun marchio; consultare SOURCES.md. Per Trade Republic la fonte dichiara CC BY-SA 4.0, mantenuta per gli adattamenti del logo.
- Gli ABI non sono stati verificati e sono volutamente null. Alias e denominazioni storiche sono suggerimenti per ricerca, non una tabella di fusioni societarie; non attribuire automaticamente un conto storico al soggetto attuale.
- I colori suggeriti sono indicazioni estetiche, non una certificazione del colore ufficiale.
- Nessun file del progetto su Odino è stato modificato.

## Verifica

Verificati XML, presenza del viewBox, assenza di elementi raster e riferimenti esterni nei loghi, corrispondenza dei file indicati nel registro, rendering delle varianti principali e monocromatiche tramite Inkscape. Il catalogo HTML è autonomo; la prova di interazione in Chromium non è stata completata perché il binario del browser non era disponibile nell'ambiente di preparazione. L'esempio Angular non è stato compilato nel repository dell'utente.
