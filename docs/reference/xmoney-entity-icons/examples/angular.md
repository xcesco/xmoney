# Esempio Angular

## Registro e risoluzione

Adattare i tipi al progetto già esistente. `registry.json` può essere caricato mediante import statico o HttpClient. Copiare gli SVG e il registro nella directory degli asset effettivamente configurata dal progetto. Usare identificativi qualificati (ad es. `payment:credit-card`, `account:bank-account`, `investment:bond`), evitando collisioni fra nomi di gruppi diversi.

```typescript
export type IconGroup =
  | 'account' | 'payment' | 'investment' | 'transaction'
  | 'category' | 'entity' | 'status' | 'navigation';

export interface EntityIcon {
  id: string;
  group: IconGroup;
  key: string;
  labelIt: string;
  aliases: string[];
  suggestedColor: string;
  asset: string;
}

export type IconColorMode = 'theme' | 'semantic' | 'custom';
```

Risolvere i percorsi esclusivamente dal registro locale. Usare `navigation:generic` come fallback. Gli alias possono essere ambigui e sono da risolvere nel gruppo corretto. Non usare gli alias per deduzioni contabili.

## CSS mask (componente generico)

```html
<span
  class="xm-entity-icon"
  [style.--icon-url]="iconMaskUrl"
  [style.--icon-color]="resolvedColor"
  [style.--icon-size]="sizePx + 'px'"
  role="img"
  [attr.aria-label]="label">
</span>
```

```css
.xm-entity-icon {
  display: inline-block;
  flex: 0 0 auto;
  width: var(--icon-size, 24px);
  height: var(--icon-size, 24px);
  background: var(--icon-color, currentColor);
  mask: var(--icon-url) center / contain no-repeat;
  -webkit-mask: var(--icon-url) center / contain no-repeat;
}
```

`iconMaskUrl` è prodotto dal componente a partire da un percorso consentito nel registro, ad esempio `url("assets/entity-icons/icons/payment/credit-card.svg")`. Validare dimensioni e colore. Non accettare URL o SVG arbitrari dall'utente. Impostare `aria-hidden="true"` invece di role/aria-label quando un'etichetta visibile accanto all'icona descrive già il concetto.

## Angular Material (alternativa)

Si può registrare un asset locale con MatIconRegistry e poi renderizzare con mat-icon. In questo caso il tracciato inline usa currentColor, e il colore CSS deriva dal tema. Non usare bypass di sanitizzazione su valori non verificati. Non caricare due librerie iconografiche per la stessa funzione.

## UI Gallery

Separare per gruppo: conti, pagamenti, strumenti, movimenti, categorie, entità, stati, navigazione. Aggiungere ricerca e selettore del colore. Verificare 16, 20, 24 e 32px, modalità chiara/scura e fallback. Verificare sempre accessibilità, leggibilità e presenza di etichette significative.
