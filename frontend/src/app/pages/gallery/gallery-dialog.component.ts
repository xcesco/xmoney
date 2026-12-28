import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import {
  MatDialogActions,
  MatDialogClose,
  MatDialogContent,
  MatDialogTitle,
} from '@angular/material/dialog';
import { MatButton } from '@angular/material/button';

import { SettingsService } from '../../core/settings.service';

/** The gallery's example modal dialog: presentational, no logic. */
@Component({
  selector: 'app-gallery-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogTitle, MatDialogContent, MatDialogActions, MatDialogClose, MatButton],
  template: `
    <h2 mat-dialog-title data-testid="gallery-dialog-title">
      {{ settings.t('gallery.dialogTitle') }}
    </h2>
    <mat-dialog-content>{{ settings.t('gallery.dialogBody') }}</mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" mat-dialog-close data-testid="dialog-cancel">
        {{ settings.t('common.cancel') }}
      </button>
      <button mat-flat-button type="button" mat-dialog-close data-testid="dialog-confirm">
        {{ settings.t('common.ok') }}
      </button>
    </mat-dialog-actions>
  `,
})
export class GalleryDialogComponent {
  protected readonly settings = inject(SettingsService);
}