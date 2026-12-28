import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mergeState, checkConcurrentAttendance, MergeConflict } from '../public/shared-merge.mjs';

const EMPTY = { revision: 0, data: null, history: [] };

export function createSqliteStore(databasePath, { historyUnion, maxRevisions = 200 } = {}) {
  if (databasePath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(databasePath)), { recursive: true });
  const db = new DatabaseSync(databasePath);
  db.exec('CREATE TABLE IF NOT EXISTS revisions (revision INTEGER PRIMARY KEY, saved_at TEXT NOT NULL, payload TEXT NOT NULL, history TEXT NOT NULL)');
  const latest = db.prepare('SELECT * FROM revisions ORDER BY revision DESC LIMIT 1');
  const latestRevision = db.prepare('SELECT MAX(revision) AS revision FROM revisions');
  const get = db.prepare('SELECT * FROM revisions WHERE revision = ?');
  const insert = db.prepare('INSERT INTO revisions (revision, saved_at, payload, history) VALUES (?, ?, ?, ?)');
  const prune = db.prepare('DELETE FROM revisions WHERE revision < ?');
  const unpack = row => row
    ? { revision: row.revision, data: JSON.parse(row.payload), history: JSON.parse(row.history) }
    : { ...EMPTY };

  return {
    provider: 'sqlite',
    async getLatestRevision() {
      return latestRevision.get().revision || 0;
    },
    async getLatest() {
      return unpack(latest.get());
    },
    async getRevision(revision) {
      return unpack(get.get(revision));
    },
    async commit({ baseRevision, data: inputData, history: inputHistory }) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const current = unpack(latest.get());
        let data = inputData;
        if (baseRevision === 0 && current.revision > 0) {
          db.exec('ROLLBACK');
          return { conflict: true, message: 'มีข้อมูลกลางแล้ว', current };
        }
        if (baseRevision !== current.revision) {
          const base = unpack(get.get(baseRevision));
          if (!base.data) throw new MergeConflict('สำเนาต้นทางหมดอายุ');
          checkConcurrentAttendance(base.data, data, current.data);
          data = mergeState(base.data, data, current.data);
        }
        const history = historyUnion(current.history, inputHistory);
        const revision = current.revision + 1;
        insert.run(revision, new Date().toISOString(), JSON.stringify(data), JSON.stringify(history));
        prune.run(Math.max(1, revision - (maxRevisions - 1)));
        db.exec('COMMIT');
        return { conflict: false, revision, data, history };
      } catch (error) {
        db.exec('ROLLBACK');
        if (error instanceof MergeConflict) {
          return { conflict: true, message: error.message, current: unpack(latest.get()) };
        }
        throw error;
      }
    },
    close() {
      db.close();
    }
  };
}
