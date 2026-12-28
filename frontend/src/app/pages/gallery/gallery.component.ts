import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatCard, MatCardContent, MatCardHeader, MatCardTitle } from '@angular/material/card';
import { MatCheckbox } from '@angular/material/checkbox';
import { MatDialog } from '@angular/material/dialog';
import { MatFormField, MatHint, MatInput, MatLabel } from '@angular/material/input';
import { MatRadioModule } from '@angular/material/radio';
import { MatSnackBar } from '@angular/material/snack-bar';

import { EntityIconsService, IconColorMode, IconGroup, IconSize } from '../../core/entity-icons.service';
import {
  FinancialInstitutionsService,
  InstitutionIconMode,
} from '../../core/financial-institutions.service';
import { TranslationKey } from '../../core/i18n';
import { SettingsService } from '../../core/settings.service';
import { AmountComponent } from '../../ui/amount.component';
import { BadgeComponent } from '../../ui/badge.component';
import { FinancialInstitutionIconComponent } from '../../ui/financial-institution-icon.component';
import { DeltaComponent } from '../../ui/delta.component';
import { EmptyStateComponent } from '../../ui/empty-state.component';
import { ErrorStateComponent } from '../../ui/error-state.component';
import { LoadingComponent } from '../../ui/loading.component';
import { ConfirmService } from '../../ui/confirm.service';
import { XmTone } from '../../ui/tone';
import { XMoneyIconComponent } from '../../ui/xmoney-icon.component';
import { GalleryDialogComponent } from './gallery-dialog.component';

/** Swatch names emitted as `--xmoney-<name>` colour tokens. */
const SWATCHES = [
  'primary',
  'secondary',
  'positive',
  'negative',
  'warning',
  'bg',
  'surface',
  'border',
  'text',
  'text-muted',
] as const;

/** Material Symbols ligatures shown in the iconography section. */
const ICONS = [
  'space_dashboard',
  'account_balance',
  'receipt_long',
  'trending_up',
  'calendar_month',
  'savings',
  'summarize',
  'settings',
  'storage',
  'palette',
  'search',
  'light_mode',
  'dark_mode',
  'brightness_auto',
  'refresh',
  'check',
] as const;

/** The five standard pictogram sizes (design tokens `--xmoney-icon-*`). */
const ENTITY_SIZES: readonly IconSize[] = [16, 20, 24, 32, 48];

/**
 * Logo + pictogram combination examples (Task 016 §6): a bank logo marks
 * the institution, the entity pictogram marks the account kind — the two
 * channels never substitute for each other.
 */
const ENTITY_COMBOS = [
  { bankId: 'fineco', iconId: 'account:bank-account', labelKey: 'gallery.entities.comboBank' },
  { bankId: 'postepay', iconId: 'payment:prepaid-card', labelKey: 'gallery.entities.comboCard' },
  { bankId: 'unicredit', iconId: 'account:investment-account', labelKey: 'gallery.entities.comboInvest' },
  { bankId: null, iconId: 'account:cash-account', labelKey: 'gallery.entities.comboCash' },
] as const satisfies ReadonlyArray<{
  bankId: string | null;
  iconId: string;
  labelKey: TranslationKey;
}>;

/** Neutral demo rows for the table section (no financial meaning). */
const DEMO_ROWS = [
  { name: 'Alpha', value: 1234.5, delta: 3.4, tone: 'positive' as XmTone },
  { name: 'Beta', value: -42.75, delta: -1.2, tone: 'negative' as XmTone },
  { name: 'Gamma', value: 0, delta: 0, tone: 'neutral' as XmTone },
] as const;

/**
 * The development UI gallery: every design-system component in its
 * variants and states, used to verify palette, typography, themes and
 * accessibility coherence. No financial logic.
 */
@Component({
  selector: 'app-gallery',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatButton,
    MatCard,
    MatCardContent,
    MatCardHeader,
    MatCardTitle,
    MatCheckbox,
    MatFormField,
    MatHint,
    MatInput,
    MatLabel,
    MatRadioModule,
    AmountComponent,
    BadgeComponent,
    DeltaComponent,
    EmptyStateComponent,
    ErrorStateComponent,
    FinancialInstitutionIconComponent,
    LoadingComponent,
    XMoneyIconComponent,
  ],
  templateUrl: './gallery.component.html',
  styleUrl: './gallery.component.scss',
})
export class GalleryComponent {
  protected readonly settings = inject(SettingsService);

  /** Task 015 — the institution catalogue backs the icon section. */
  protected readonly institutions = inject(FinancialInstitutionsService).institutions;

  /** Task 015 — icon section controls (mode, size, colour). */
  protected readonly banksMode = signal<InstitutionIconMode>('monochrome');
  protected readonly banksSize = signal(40);
  protected readonly banksUseSuggested = signal(true);
  protected readonly banksCustomColor = signal('#E2001A');

  /** Task 016 — the entity catalogue backs the pictogram section. */
  private readonly entityIconsService = inject(EntityIconsService);
  protected readonly entityGroups = this.entityIconsService.groups;
  protected readonly entitySizes = ENTITY_SIZES;
  protected readonly entityCombos = ENTITY_COMBOS;

  /** Entity section controls (group filter, search, colour mode, size). */
  protected readonly entityGroup = signal<'all' | IconGroup>('all');
  protected readonly entitySearchTerm = signal('');
  protected readonly entityMode = signal<IconColorMode>('theme');
  protected readonly entityColor = signal('#E2001A');
  protected readonly entitySize = signal<IconSize>(32);

  /** Search ∩ group filter — every catalogue cell shown in the grid. */
  protected readonly entityCells = computed(() => {
    const found = this.entityIconsService.search(this.entitySearchTerm());
    const group = this.entityGroup();
    return group === 'all' ? found : found.filter((icon) => icon.group === group);
  });

  protected groupLabel(id: 'all' | IconGroup): string {
    if (id === 'all') return this.settings.t('gallery.entities.groupAll');
    return (
      this.entityGroups.find((group) => group.id === id)?.labelIt ??
      this.settings.t('gallery.entities.groupAll')
    );
  }

  protected entityColorFor(mode: IconColorMode): string | null {
    return mode === 'custom' ? this.entityColor() : null;
  }

  /**
   * The size select's options are the standard scale; the e2e image's
   * Chromium lacks `HTMLSelectElement.valueAsNumber`, so parse `value`.
   */
  protected setEntitySize(event: Event): void {
    const value = Number((event.target as HTMLSelectElement).value);
    this.entitySize.set((ENTITY_SIZES.find((size) => size === value) ?? 32) as IconSize);
  }

  private readonly dialog = inject(MatDialog);
  private readonly snackbar = inject(MatSnackBar);
  private readonly confirmService = inject(ConfirmService);

  protected readonly swatches = SWATCHES;
  protected readonly icons = ICONS;
  protected readonly demoRows = DEMO_ROWS;
  protected readonly tones: readonly XmTone[] = ['neutral', 'positive', 'negative', 'info', 'warning'];

  protected readonly demoCheckbox = signal(false);
  protected readonly demoRadio = signal('a');

  openDialog(): void {
    this.dialog.open(GalleryDialogComponent, { width: 'min(420px, 92vw)' });
  }

  /** Showcases the generic confirmation dialog (state-change rule). */
  openConfirm(): void {
    this.confirmService
      .confirm({
        title: this.settings.t('gallery.confirmTitle'),
        message: this.settings.t('gallery.confirmBody'),
        icon: 'help',
        tone: 'warning',
      })
      .subscribe((confirmed) => {
        this.snackbar.open(
          this.settings.t(confirmed ? 'gallery.confirmYes' : 'gallery.confirmNo'),
          this.settings.t('common.ok'),
          { duration: 3000 },
        );
      });
  }

  showNotification(): void {
    this.snackbar.open(this.settings.t('gallery.notifyMessage'), this.settings.t('common.ok'), {
      duration: 4000,
      panelClass: 'xm-snackbar',
    });
  }

  onRetry(): void {
    this.showNotification();
  }

  protected toneKey(tone: XmTone): TranslationKey {
    return `gallery.tone.${tone}` as TranslationKey;
  }
}