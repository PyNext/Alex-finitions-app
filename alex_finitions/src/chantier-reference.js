'use strict';

const LEGACY_YEAR = 2026; // Existing rows have no creation date. Start their numbering in 2026.

function installChantierReferences(sql, transaction) {
  transaction(() => {
    sql.exec(`
      CREATE TABLE IF NOT EXISTS chantier_references (
        chantier_id INTEGER PRIMARY KEY REFERENCES chantiers(id) ON DELETE CASCADE,
        year INTEGER NOT NULL,
        sequence INTEGER NOT NULL CHECK (sequence > 0),
        UNIQUE (year, sequence)
      );
      CREATE TABLE IF NOT EXISTS chantier_reference_counters (
        year INTEGER PRIMARY KEY,
        last_sequence INTEGER NOT NULL CHECK (last_sequence >= 0)
      );
    `);
    // Run once, even if the first launch has no projects.
    const initialize = sql.prepare('INSERT OR IGNORE INTO chantier_reference_counters VALUES (?, 0)').run(LEGACY_YEAR);
    if (!initialize.changes) return;
    sql.prepare(`INSERT INTO chantier_references (chantier_id, year, sequence)
      SELECT id, ?, ROW_NUMBER() OVER (ORDER BY id) FROM chantiers`).run(LEGACY_YEAR);
    sql.prepare(`UPDATE chantier_reference_counters SET last_sequence = (
      SELECT COALESCE(MAX(sequence), 0) FROM chantier_references WHERE year=?
    ) WHERE year=?`).run(LEGACY_YEAR, LEGACY_YEAR);
  }, true);
}

function createWithChantierReference(sql, year, insert) {
  // A savepoint is atomic both for direct creation and inside a quote's transaction.
  sql.exec('SAVEPOINT new_chantier_reference');
  try {
    const { last_sequence } = sql.prepare(`
      INSERT INTO chantier_reference_counters VALUES (?, 1)
      ON CONFLICT(year) DO UPDATE SET last_sequence=last_sequence+1
      RETURNING last_sequence`).get(year);
    const id = insert();
    sql.prepare('INSERT INTO chantier_references VALUES (?, ?, ?)').run(id, year, last_sequence);
    sql.exec('RELEASE new_chantier_reference');
    return id;
  } catch (error) {
    sql.exec('ROLLBACK TO new_chantier_reference; RELEASE new_chantier_reference');
    throw error;
  }
}

module.exports={installChantierReferences,createWithChantierReference};
