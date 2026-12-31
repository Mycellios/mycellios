// Private seller SQLite only. Never run against the coordinator database.
export function initializeMediaSales(db) {
  db.exec(`PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS sales (
      sale TEXT PRIMARY KEY, owner TEXT NOT NULL, fingerprint TEXT NOT NULL,
      id TEXT UNIQUE NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','completed','failed'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_pending ON sales(state) WHERE state='pending';`);
}
