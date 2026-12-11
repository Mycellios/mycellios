/**
 * Private, cookie-free site and network analytics. On PostgreSQL the migration owner applies
 * this SQL (the runtime role has no CREATE); SQLite creates it at startup. No IP address, user
 * agent or account is stored: visitors are counted by a salted daily hash whose salt is deleted
 * after two days, and machines by their internal worker id and coarse edge country.
 */
export const siteAnalyticsSchemaSql = `CREATE TABLE IF NOT EXISTS site_page_views_daily (
  day TEXT NOT NULL,
  path TEXT NOT NULL,
  views BIGINT NOT NULL,
  PRIMARY KEY (day, path)
);
CREATE TABLE IF NOT EXISTS site_visit_countries_daily (
  day TEXT NOT NULL,
  country TEXT NOT NULL,
  views BIGINT NOT NULL,
  PRIMARY KEY (day, country)
);
CREATE TABLE IF NOT EXISTS site_visitors_daily (
  day TEXT NOT NULL,
  visitor TEXT NOT NULL,
  PRIMARY KEY (day, visitor)
);
CREATE TABLE IF NOT EXISTS site_analytics_salts (
  day TEXT PRIMARY KEY,
  salt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS network_worker_presence_daily (
  day TEXT NOT NULL,
  worker_id TEXT NOT NULL,
  country TEXT,
  first_seen BIGINT NOT NULL,
  last_seen BIGINT NOT NULL,
  samples BIGINT NOT NULL,
  PRIMARY KEY (day, worker_id)
)`;
