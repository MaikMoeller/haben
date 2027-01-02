// Ohne Zugriff auf die Umgebung: scripts/migrationen lädt test-db-lauf.ts auch mit einer TEST_DATABASE_URL, die keine Adresse ist

/** Dieselbe Verbindung mit einer anderen Datenbank */
export function withDatabase(url: string, database: string): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

export function databaseName(url: string): string {
  return decodeURIComponent(new URL(url).pathname.slice(1));
}
