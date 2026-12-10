'use strict';

function createInvoiceSettings(sql) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS invoice_preferences (
      id INTEGER PRIMARY KEY CHECK(id=1),
      due_days INTEGER NOT NULL CHECK(due_days BETWEEN 0 AND 365)
    );
  `);
  return {
    getDueDays:()=>sql.prepare('SELECT due_days FROM invoice_preferences WHERE id=1').get()?.due_days??15,
    setDueDays:days=>sql.prepare(`INSERT INTO invoice_preferences(id,due_days) VALUES(1,?)
      ON CONFLICT(id) DO UPDATE SET due_days=excluded.due_days`).run(days),
  };
}
module.exports={ createInvoiceSettings };
