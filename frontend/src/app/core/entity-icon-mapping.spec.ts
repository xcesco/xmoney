import { TestBed } from '@angular/core/testing';

import {
  ACCOUNT_KIND_ICON_IDS,
  TRANSACTION_STATUS_ICON_IDS,
  accountKindIconId,
  healthCheckIconId,
  transactionStatusIconId,
} from './entity-icon-mapping';
import { EntityIconsService } from './entity-icons.service';
import type { AccountKind, TransactionStatus } from './models';

const KINDS: readonly AccountKind[] = ['bank', 'cash', 'credit', 'investment', 'other'];
const STATUSES: readonly TransactionStatus[] = ['uncleared', 'cleared', 'reconciled'];

describe('entity-icon mapping', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({});
  });

  it('maps every AccountKind to a catalogue id', () => {
    const icons = TestBed.inject(EntityIconsService);
    for (const kind of KINDS) {
      const id = ACCOUNT_KIND_ICON_IDS[kind];
      expect(icons.byId(id), `${kind} → ${id}`).not.toBeNull();
      expect(accountKindIconId(kind)).toBe(id);
    }
    expect(ACCOUNT_KIND_ICON_IDS.bank).toBe('account:bank-account');
    expect(ACCOUNT_KIND_ICON_IDS.cash).toBe('account:cash-account');
    expect(ACCOUNT_KIND_ICON_IDS.credit).toBe('account:credit-card-account');
    expect(ACCOUNT_KIND_ICON_IDS.investment).toBe('account:investment-account');
    // Documented gap: no generic-account pictogram → the fallback glyph.
    expect(ACCOUNT_KIND_ICON_IDS.other).toBe('navigation:generic');
  });

  it('maps every TransactionStatus to a catalogue id', () => {
    const icons = TestBed.inject(EntityIconsService);
    for (const status of STATUSES) {
      const id = TRANSACTION_STATUS_ICON_IDS[status];
      expect(icons.byId(id), `${status} → ${id}`).not.toBeNull();
      expect(transactionStatusIconId(status)).toBe(id);
    }
    expect(TRANSACTION_STATUS_ICON_IDS.uncleared).toBe('status:pending');
    expect(TRANSACTION_STATUS_ICON_IDS.cleared).toBe('status:reconciled');
    expect(TRANSACTION_STATUS_ICON_IDS.reconciled).toBe('status:reconciled');
  });

  it('degrades unknown or null values to the fallback', () => {
    expect(accountKindIconId('mortgage')).toBe('navigation:generic');
    expect(accountKindIconId(null)).toBe('navigation:generic');
    expect(transactionStatusIconId('voided')).toBe('navigation:generic');
    expect(transactionStatusIconId(null)).toBe('navigation:generic');
  });

  it('maps the dashboard health checks', () => {
    expect(healthCheckIconId(true)).toBe('status:reconciled');
    expect(healthCheckIconId(false)).toBe('status:error');
  });
});