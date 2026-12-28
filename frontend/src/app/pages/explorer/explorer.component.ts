import { Component, computed, inject, signal } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatProgressSpinner } from '@angular/material/progress-spinner';

import { ApiService, isSourceMissing } from '../../core/api.service';
import {
  JsonValue,
  RecordPage,
  Relationship,
  TableSchema,
  TableSummary,
} from '../../core/models';
import { SettingsService } from '../../core/settings.service';

const DEFAULT_LIMIT = 50;

/** Renders one API cell value as display text. */
export function formatCell(value: JsonValue): string {
  if (value === null) return 'NULL';
  if (typeof value === 'object' && '$blob_hex' in value) {
    const hex = value.$blob_hex;
    return hex.length > 24 ? `BLOB ${hex.slice(0, 24)}…` : `BLOB ${hex}`;
  }
  return String(value);
}

/**
 * Database Explorer: browse tables/views, inspect their schema and page
 * through their records. All data comes from the read-only API.
 */
@Component({
  selector: 'app-explorer',
  imports: [MatButton, MatProgressSpinner],
  templateUrl: './explorer.component.html',
  styleUrl: './explorer.component.scss',
})
export class ExplorerComponent {
  protected readonly api = inject(ApiService);
  protected readonly settings = inject(SettingsService);

  // Table list + client-side filter (name or description substring).
  protected readonly tables = signal<TableSummary[]>([]);
  protected readonly tablesLoading = signal(true);
  protected readonly tablesError = signal<string | null>(null);
  /** Issue #1 (empty first run): the source views answer 409 — a
   * first-run state, not a failure (the pane shows the hint instead). */
  protected readonly sourceMissing = signal(false);
  protected readonly filter = signal('');

  protected readonly filteredTables = computed(() => {
    const needle = this.filter().trim().toLowerCase();
    const tables = this.tables();
    if (!needle) return tables;
    return tables.filter(
      (t) =>
        t.name.toLowerCase().includes(needle) ||
        (t.description ?? '').toLowerCase().includes(needle),
    );
  });

  // Selected table: schema, records and relationships.
  protected readonly selected = signal<TableSummary | null>(null);
  protected readonly schema = signal<TableSchema | null>(null);
  protected readonly schemaLoading = signal(false);
  protected readonly schemaError = signal<string | null>(null);

  protected readonly records = signal<RecordPage | null>(null);
  protected readonly recordsLoading = signal(false);
  protected readonly recordsError = signal<string | null>(null);
  protected readonly limit = signal(DEFAULT_LIMIT);
  protected readonly offset = signal(0);
  protected readonly orderBy = signal<string | null>(null);
  protected readonly orderDesc = signal(false);

  protected readonly relationships = signal<Relationship[]>([]);
  protected readonly relationshipsLoading = signal(false);

  protected readonly formatCell = formatCell;

  constructor() {
    this.loadTables();
    this.loadRelationships();
  }

  onFilter(event: Event): void {
    this.filter.set((event.target as HTMLInputElement).value);
  }

  loadTables(): void {
    this.tablesLoading.set(true);
    this.tablesError.set(null);
    this.sourceMissing.set(false);
    this.api.tables().subscribe({
      next: (tables) => {
        this.tables.set(tables);
        this.tablesLoading.set(false);
      },
      error: (err: unknown) => {
        if (isSourceMissing(err)) {
          this.sourceMissing.set(true);
        } else {
          this.tablesError.set(err instanceof Error ? err.message : String(err));
        }
        this.tablesLoading.set(false);
      },
    });
  }

  loadRelationships(): void {
    this.relationshipsLoading.set(true);
    this.api.relationships().subscribe({
      next: (rels) => {
        this.relationships.set(rels);
        this.relationshipsLoading.set(false);
      },
      error: () => this.relationshipsLoading.set(false),
    });
  }

  select(table: TableSummary): void {
    this.selected.set(table);
    this.offset.set(0);
    this.orderBy.set(null);
    this.orderDesc.set(false);
    this.loadSchema(table.name);
    this.loadRecords();
  }

  clearSelection(): void {
    this.selected.set(null);
    this.schema.set(null);
    this.records.set(null);
  }

  loadSchema(name: string): void {
    this.schemaLoading.set(true);
    this.schemaError.set(null);
    this.api.tableSchema(name).subscribe({
      next: (schema) => {
        this.schema.set(schema);
        this.schemaLoading.set(false);
      },
      error: (err: unknown) => {
        this.schemaError.set(err instanceof Error ? err.message : String(err));
        this.schemaLoading.set(false);
      },
    });
  }

  loadRecords(): void {
    const table = this.selected();
    if (!table) return;
    this.recordsLoading.set(true);
    this.recordsError.set(null);
    const orderBy = this.orderBy();
    this.api
      .tableRecords(table.name, {
        limit: this.limit(),
        offset: this.offset(),
        ...(orderBy ? { order_by: orderBy, order: this.orderDesc() ? 'desc' : 'asc' } : {}),
      })
      .subscribe({
        next: (page) => {
          this.records.set(page);
          this.recordsLoading.set(false);
        },
        error: (err: unknown) => {
          this.recordsError.set(err instanceof Error ? err.message : String(err));
          this.recordsLoading.set(false);
        },
      });
  }

  sortBy(column: string): void {
    if (this.orderBy() === column) {
      this.orderDesc.update((desc) => !desc);
    } else {
      this.orderBy.set(column);
      this.orderDesc.set(false);
    }
    this.offset.set(0);
    this.loadRecords();
  }

  previousPage(): void {
    this.offset.update((o) => Math.max(0, o - this.limit()));
    this.loadRecords();
  }

  nextPage(): void {
    this.offset.update((o) => o + this.limit());
    this.loadRecords();
  }

  /** Relationships touching the selected table (in either direction). */
  protected readonly selectedRelationships = computed(() => {
    const table = this.selected();
    if (!table) return [];
    return this.relationships().filter(
      (r) => r.from_table === table.name || r.to_table === table.name,
    );
  });

  protected readonly pageCount = computed(() => {
    const page = this.records();
    if (!page || page.total === 0) return 1;
    return Math.max(1, Math.ceil(page.total / this.limit()));
  });

  protected readonly currentPage = computed(() => {
    const page = this.records();
    if (!page) return 1;
    return Math.floor(page.offset / this.limit()) + 1;
  });
}