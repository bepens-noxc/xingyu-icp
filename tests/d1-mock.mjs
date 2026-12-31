import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

// Only the public D1 APIs used by the Pages handler, backed by real SQLite.
export class D1Mock {
  constructor(filename = ':memory:') {
    this.sqlite = new DatabaseSync(filename);
    this.sqlite.exec('PRAGMA foreign_keys = ON');
  }
  migrate() {
    this.sqlite.exec(readFileSync(new URL('../migrations/0001.sql', import.meta.url), 'utf8'));
    return this;
  }
  prepare(sql) { return new D1Statement(this, sql); }
  async batch(statements) {
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      const results = statements.map((statement) => statement.execute());
      this.sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }
  async exec(sql) {
    this.sqlite.exec(sql);
    return { count: 1, duration: 0 };
  }
  close() { this.sqlite.close(); }
}

class D1Statement {
  constructor(db, sql, params = []) { this.db = db; this.sql = sql; this.params = params; }
  bind(...params) {
    if (params.some((value) => value === undefined)) throw new TypeError('D1 does not accept undefined bindings');
    return new D1Statement(this.db, this.sql, params);
  }
  async first(column) {
    const row = this.db.sqlite.prepare(this.sql).get(...this.params);
    return row ? (column === undefined ? { ...row } : row[column]) : null;
  }
  execute() {
    const statement = this.db.sqlite.prepare(this.sql);
    if (statement.columns().length) {
      return { success: true, results: statement.all(...this.params).map((row) => ({ ...row })),
        meta: { changes: 0, last_row_id: 0, duration: 0 } };
    }
    const result = statement.run(...this.params);
    return { success: true, results: [], meta: { changes: Number(result.changes),
      last_row_id: Number(result.lastInsertRowid), duration: 0 } };
  }
  async all() { return this.execute(); }
  async run() { return this.execute(); }
}
