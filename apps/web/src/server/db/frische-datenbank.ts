import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { createTestDatabase, startRun } from "../test-db-lauf.ts";

// Die URL dient nur zum Anlegen und Löschen. Keine Verbindung zur Anwendungsdatenbank übernehmen.
export async function frischeDatenbank<T>(pruefen: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const basis = process.env.TEST_DATABASE_URL;
  if (!basis) throw new Error("TEST_DATABASE_URL für eine frische Testdatenbank fehlt");
  const name = `haben_migration_${randomUUID().replaceAll("-", "")}`;
  const url = new URL(basis);
  url.pathname = `/${name}`;
  const optionen = { max: 1, onnotice: () => {} };
  const endRun = await startRun(basis);
  const admin = postgres(basis, optionen);
  try {
    await createTestDatabase(basis, name);
    try {
      const sql = postgres(url.toString(), { ...optionen, database: name });
      try {
        const [db] = await sql`select current_database() as name`;
        if (db?.name !== name) throw new Error("Unerwartete Testdatenbank");
        return await pruefen(sql);
      } finally {
        await sql.end();
      }
    } finally {
      await admin`drop database ${admin(name)}`;
    }
  } finally {
    await admin.end();
    await endRun();
  }
}
