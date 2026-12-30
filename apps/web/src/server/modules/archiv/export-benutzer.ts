import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { isRolle, ROLLEN_LABEL } from "../../../lib/rollen.ts";
import { db, schema } from "../../db/index.ts";
import { csv, type CsvValue, iso } from "./csv.ts";
import { berlinStart } from "./jahr.ts";

/*
 * protokoll/benutzer.csv (#4423): wer hinter den Kennungen in der Spalte „Benutzer“ von audit.csv steht, damit das Archiv
 * auch ohne laufende Instanz zeigt, wer was geändert hat (GoBD, BMF-Schreiben vom 28.11.2019, Rz. 107 bis 111). Die
 * Steuerberatung bekommt dieselbe Datei: Ohne Namen ließe sich in ihrem Archiv keine Änderung nachvollziehen.
 */

const HEADER = ["ID", "Art", "Name", "Rolle", "Angelegt am", "Entfernt am"];

interface Konto {
  id: string;
  name: string;
  rolle: string | null;
  angelegt: Date;
  entfernt: Date | null;
}

/** Bestehende Konten und entfernte; deren letzter Stand steht im Audit-Log (removeAccount in modules/zugang) */
async function konten(year: number): Promise<Konto[]> {
  const { user, auditLog, userLogins } = schema;
  const ende = berlinStart(year + 1);
  const alt = (feld: string) => sql<string>`${auditLog.oldValue} ->> ${feld}::text`;
  const angelegtAlt = sql`(${alt("created_at")})::timestamptz`.mapWith(user.createdAt);
  const [bestehende, entfernte, anmeldungen] = await Promise.all([
    db.select({ id: user.id, name: user.name, rolle: user.role, angelegt: user.createdAt }).from(user).where(lt(user.createdAt, ende)),
    db
      .select({
        id: sql<string>`${auditLog.rowId}`,
        name: alt("name"),
        rolle: sql<string | null>`${alt("role")}`,
        angelegt: angelegtAlt,
        entfernt: auditLog.at,
      })
      .from(auditLog)
      .where(and(eq(auditLog.tableName, "user"), eq(auditLog.action, "DELETE"), lt(angelegtAlt, ende))),
    // Im SSO-Modus hat das Konto keine Rolle, und sie kann wechseln: Es zählt die letzte Anmeldung bis zum Jahresende
    db
      .selectDistinctOn([userLogins.userId], { id: userLogins.userId, rolle: userLogins.role })
      .from(userLogins)
      .where(lt(userLogins.at, ende))
      .orderBy(userLogins.userId, desc(userLogins.at), desc(userLogins.id)),
  ]);
  const rollen = new Map(anmeldungen.map((a) => [a.id, a.rolle]));
  return [...bestehende.map((k) => ({ ...k, entfernt: null })), ...entfernte].map((k) => ({ ...k, rolle: k.rolle ?? rollen.get(k.id) ?? null }));
}

/** Konto-IDs je E-Mail-Adresse, auch zu früheren Adressen: Einige Einstellungen schrieben bis 2026 die Adresse statt der ID */
async function kontenJeAdresse(adressen: string[]): Promise<Map<string, Set<string>>> {
  const ergebnis = new Map(adressen.map((adresse) => [adresse, new Set<string>()]));
  if (adressen.length === 0) return ergebnis;
  const { user, auditLog } = schema;
  const imProtokoll = (wert: typeof auditLog.oldValue | typeof auditLog.newValue) => {
    const email = sql<string>`${wert} ->> 'email'`;
    return db
      .selectDistinct({ id: sql<string>`${auditLog.rowId}`, email })
      .from(auditLog)
      .where(and(eq(auditLog.tableName, "user"), inArray(email, adressen)));
  };
  const treffer = await Promise.all([
    db.select({ id: user.id, email: user.email }).from(user).where(inArray(user.email, adressen)),
    imProtokoll(auditLog.oldValue),
    imProtokoll(auditLog.newValue),
  ]);
  for (const { id, email } of treffer.flat()) ergebnis.get(email)?.add(id);
  return ergebnis;
}

const TOKEN = /^api:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}):/;

/** Kennungen ohne Konto: API-Tokens (tokenActor in modules/mcp, früher ohne ID), Dienste und was sich nicht zuordnen lässt */
async function ohneKonto(kennungen: string[]): Promise<CsvValue[][]> {
  const ids = kennungen.flatMap((kennung) => TOKEN.exec(kennung)?.[1] ?? []);
  const { mcpTokens } = schema;
  const tokens = ids.length
    ? await db.select({ id: mcpTokens.id, angelegt: mcpTokens.createdAt, entfernt: mcpTokens.revokedAt }).from(mcpTokens).where(inArray(mcpTokens.id, ids))
    : [];
  return kennungen.map((kennung) => {
    if (kennung.startsWith("system:")) return [kennung, "Dienst von Haben", kennung.slice("system:".length), "", "", ""];
    if (!kennung.startsWith("api:")) return [kennung, "Nicht zugeordnet", "", "", "", ""];
    const id = TOKEN.exec(kennung)?.[1];
    const token = tokens.find((t) => t.id === id);
    return [kennung, "API-Token", kennung.replace(id ? TOKEN : /^api:/, ""), "", iso(token?.angelegt), iso(token?.entfernt)];
  });
}

/** Nur Kennungen aus der Spalte „Benutzer“. Mehrdeutige Adressen keiner Person zuschreiben. */
export async function benutzerCsv(year: number, aktiv: ReadonlySet<string>): Promise<Uint8Array> {
  const alle = new Map((await konten(year)).map((k) => [k.id, k]));
  const kennungen = [...aktiv].sort();
  const adressen = kennungen.filter((kennung) => !alle.has(kennung) && kennung.includes("@") && !/^(api|system):/.test(kennung));
  for (const [adresse, treffer] of await kontenJeAdresse(adressen)) {
    const [id] = treffer;
    const konto = id && alle.get(id);
    if (treffer.size === 1 && konto) alle.set(adresse, konto);
  }
  const personen = kennungen.flatMap((kennung) => {
    const k = alle.get(kennung);
    return k ? [[kennung, "Person", k.name, isRolle(k.rolle) ? ROLLEN_LABEL[k.rolle] : "", iso(k.angelegt), iso(k.entfernt)]] : [];
  });
  return csv(HEADER, [...personen, ...(await ohneKonto(kennungen.filter((kennung) => !alle.has(kennung))))]);
}
