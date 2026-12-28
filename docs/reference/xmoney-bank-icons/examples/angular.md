# Integrazione Angular

Esempio indicativo, da adattare al layout del progetto esistente.

## Modello

```typescript
export type BankIconMode = 'original' | 'monochrome' | 'compact';

export interface FinancialInstitution {
  id: string;
  name: string;
  aliases: string[];
  kind: string;
  abi: string | null;
  suggestedColor: string;
  original: string;
  monochrome: string;
  compact: string;
  symbol?: string;
  symbolMonochrome?: string;
}
```

Caricare `registry.json` mediante HttpClient o import statico, secondo il progetto. Validare il registro durante build/test e risolvere solo percorsi noti. Il relativo prefisso dipende dalla configurazione Angular: nell'esempio `assets/banks/`.

## Template

```html
@if (mode === 'original') {
  <img class="institution-logo" [src]="logoUrl" [alt]="institution.name">
} @else {
  <span class="institution-mask"
        [class.compact]="mode === 'compact'"
        [style.--logo-mask]="maskUrl"
        [style.--icon-color]="selectedColor"
        role="img"
        [attr.aria-label]="institution.name"></span>
}
```

Nel componente ricavare `logoUrl` e `maskUrl` esclusivamente dai riferimenti del registro locale (ad es. `maskUrl = 'url("assets/banks/monochrome/bancoposta.svg")'`). La modalità compact usa `compact/<id>.svg`, o il simbolo PT se richiesto. Se accanto all'icona è già presente il nome dell'istituto, rendere l'immagine decorativa (alt vuoto o aria-hidden).

```css
.institution-logo {
  width: 110px;
  height: 36px;
  object-fit: contain;
  padding: 4px;
  border-radius: 6px;
  background: white;
}
.institution-mask {
  display: inline-block;
  width: 110px;
  height: 36px;
  background-color: var(--icon-color, var(--xm-color-primary, currentColor));
  mask: var(--logo-mask) center / contain no-repeat;
  -webkit-mask: var(--logo-mask) center / contain no-repeat;
}
.institution-mask.compact {
  width: 36px;
  height: 36px;
}
```

Per l'utente proporre un selettore colore con default derivato dal Design System; validare i valori RGB/HEX. Evitare di cambiare arbitrariamente i brand nella modalità originale.

Includere fallback `compact/generic-bank.svg` per istituti non presenti. Conservare l'identificativo dell'istituto nel modello, non il percorso dell'immagine nel database contabile. Non forzare l'associazione ABI, perché i dati non sono stati verificati. Non eseguire contenuto SVG caricato da fonti non affidabili come HTML inline.
