import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButton } from '@angular/material/button';
import { MatCard, MatCardContent, MatCardHeader, MatCardTitle } from '@angular/material/card';
import { MatDivider } from '@angular/material/divider';
import { MatRadioModule } from '@angular/material/radio';
import { MatSnackBar } from '@angular/material/snack-bar';

import { ApiService } from '../../core/api.service';
import { Language, LANGUAGES } from '../../core/i18n';
import { BackupInfo } from '../../core/models';
import { ThemeMode, THEME_MODE_ORDER, SettingsService } from '../../core/settings.service';
import { APP_VERSION } from '../../core/version';
import { ConfirmService } from '../../ui/confirm.service';

/**
 * Settings page: language (Italian/English), theme mode (light/dark/system),
 * the owned-database backup card (Task 014 — list, run, restore through
 * D11) and the application version. Preferences persist in localStorage.
 */
@Component({
  selector: 'app-settings',
  imports: [
    MatCard,
    MatCardContent,
    MatCardHeader,
    MatCardTitle,
    MatDivider,
    MatRadioModule,
    MatButton,
  ],
  templateUrl: './settings.component.html',
  styleUrl: './settings.component.scss',
})
export class SettingsComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly version = APP_VERSION;
  protected readonly languages = LANGUAGES;
  protected readonly themeModes = THEME_MODE_ORDER;

  private readonly api = inject(ApiService);
  private readonly confirm = inject(ConfirmService);
  private readonly snackbar = inject(MatSnackBar);
  // The no-argument `takeUntilDestroyed()` needs an injection context:
  // `loadBackups()` is re-invoked from subscribe callbacks (post-backup
  // reload), where the NG0203 trap bites (Task 006 lesson).
  private readonly destroyRef = inject(DestroyRef);

  /** The backup files, newest first (empty before the first backup). */
  protected readonly backups = signal<BackupInfo[]>([]);
  /** True while a create/restore request is in flight (buttons disable). */
  protected readonly backupBusy = signal(false);

  constructor() {
    this.loadBackups();
  }

  onLanguageChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.settings.setLanguage(value === 'en' ? 'en' : 'it');
  }

  onThemeModeChange(mode: ThemeMode): void {
    this.settings.setThemeMode(mode);
  }

  protected get languageValue(): Language {
    return this.settings.language();
  }

  protected themeLabel(mode: ThemeMode): string {
    switch (mode) {
      case 'light':
        return this.settings.t('settings.themeLight');
      case 'dark':
        return this.settings.t('settings.themeDark');
      case 'system':
        return this.settings.t('settings.themeSystem');
    }
  }

  // -- Backup card (Task 014) ------------------------------------------

  /** Refreshes the backup list; a failure only notifies (the card keeps
   * showing whatever it last saw). */
  private loadBackups(): void {
    this.api
      .backups()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (list) => this.backups.set(list),
        error: () => this.notify(this.settings.t('settings.backupFailed')),
      });
  }

  /** Runs an online backup of the owned database, then refreshes. */
  protected runBackup(): void {
    this.backupBusy.set(true);
    this.api
      .createBackup()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.backupBusy.set(false);
          this.notify(this.settings.t('settings.backupCreated'));
          this.loadBackups();
        },
        error: () => {
          this.backupBusy.set(false);
          this.notify(this.settings.t('settings.backupFailed'));
        },
      });
  }

  /** Restores a backup through D11 (the current database is replaced). */
  protected restoreBackup(backup: BackupInfo): void {
    this.confirm
      .confirm({
        title: this.settings.t('settings.backupRestoreQuestion', { name: backup.name }),
        message: this.settings.t('settings.backupRestoreMessage'),
        icon: 'restore',
        tone: 'warning',
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((confirmed) => {
        if (!confirmed) {
          return;
        }
        this.backupBusy.set(true);
        this.api
          .restoreBackup(backup.name)
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe({
            next: () => {
              this.backupBusy.set(false);
              this.notify(this.settings.t('settings.backupRestored'));
              this.loadBackups();
            },
            error: () => {
              this.backupBusy.set(false);
              this.notify(this.settings.t('settings.backupFailed'));
            },
          });
      });
  }

  /** "2026-12-26 17:05 · 1,2 MB" — the name's timestamp, humanised. */
  protected stampLabel(backup: BackupInfo): string {
    const stamp = backup.created_at.replace('T', ' ').replace('Z', '');
    return `${stamp.slice(0, 16)} · ${this.sizeLabel(backup.size_bytes)}`;
  }

  /** Human-readable size (kB below a megabyte, one-decimal MB above). */
  protected sizeLabel(bytes: number): string {
    if (bytes < 1024 * 1024) {
      return `${Math.max(1, Math.round(bytes / 1024))} kB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
  }

  private notify(message: string): void {
    this.snackbar.open(message, this.settings.t('common.ok'), {
      duration: 4000,
      panelClass: 'xm-snackbar',
    });
  }
}