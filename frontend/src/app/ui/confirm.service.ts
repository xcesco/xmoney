import { Injectable, inject } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { map, Observable } from 'rxjs';

import { ConfirmDialogComponent, ConfirmDialogData } from './confirm-dialog.component';

/**
 * The confirmation rule for state-changing operations (ADR-017's
 * sibling convention): closing an account, deleting a row, … opens
 * the generic {@link ConfirmDialogComponent} before acting.
 *
 * `confirm()` resolves with `true` only when the user explicitly
 * accepts — cancel and backdrop dismissal both yield `false`.
 */
@Injectable({ providedIn: 'root' })
export class ConfirmService {
  private readonly dialog = inject(MatDialog);

  confirm(data: ConfirmDialogData): Observable<boolean> {
    const ref = this.dialog.open(ConfirmDialogComponent, {
      width: 'min(420px, 92vw)',
      data,
    });
    return ref.afterClosed().pipe(map((confirmed: unknown) => confirmed === true));
  }
}