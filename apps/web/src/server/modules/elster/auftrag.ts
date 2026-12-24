import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import type { ElsterResult } from "@haben/elster";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { isUniqueViolation, reportInternalError, UserError, userMessage } from "../../errors.ts";

/*
 * Übermittlungen an ELSTER im Hintergrund (#1300). Ein ERiC-Lauf dauert bis zu zwei Minuten; in der offenen Anfrage
 * brach jeder Proxy mit kürzerer Wartezeit sie mit 502, 504 oder 524 ab, und niemand wusste, ob sie angekommen war.
 *
 * - Die Server-Funktion legt einen Auftrag an und antwortet sofort mit seiner ID; die Oberfläche fragt `auftragStand` ab.
 * - Je Abgabe (`schluessel`) läuft höchstens ein Auftrag: Ein zweiter Klick bekommt den laufenden, statt einen zweiten
 *   zu starten (eindeutiger Index auf laufende Aufträge).
 * - Wer einen Auftrag ausführt, hält dafür eine Advisory-Sperre in einer offenen Transaktion, gesetzt vor dem Anlegen und
 *   gelöst erst nach dem Abschließen. Bei Verbindungsverlust kann die Arbeit trotzdem weiterlaufen: Die lokalen
 *   Aufträge bleiben deshalb bis zum Ende der Arbeit registriert, unabhängig von der Sperrverbindung.
 * - Verwaist wird ein Prüfen, Testen oder Abrufen zum Fehler (erneut versuchen schadet nicht), ebenso eine
 *   Echtübermittlung, die ERiC noch nicht hatte. Danach ist sie „unklar“: ERiC kann sie schon an ELSTER übergeben haben,
 *   die Antwort ist verloren. Automatisch wiederholt wird sie nie; erneut senden lässt sie sich erst, wenn der Nutzer sie
 *   geklärt hat (unklar.ts). Dasselbe gilt ohne Neustart, wenn ERiC nicht antwortet oder sich eine angenommene
 *   Übermittlung nicht speichern lässt (#3825, `UnklarError`).
 */

type Vorgang = (typeof schema.elsterJobs.$inferSelect)["operation"];

/** Was von der Antwort von ERiC am Auftrag steht */
export type ElsterAntwort = Pick<ElsterResult, "ok" | "code" | "message"> & { transferTicket: string | null };

/** Antwort der Server-Funktion; `ergebnis` gibt es nur für den Typ, damit die Oberfläche weiß, was am Ende kommt */
export interface Auftrag<R> {
  auftrag: string;
  ergebnis?: R;
}

export type AuftragStand = { status: "laeuft" } | { status: "fertig"; ergebnis: object | null } | { status: "fehler" | "unklar"; meldung: string };

/** Wer verwaiste Aufträge abschließt; eine Person war es nicht */
const SYSTEM = "system:elster-auftrag";

const sperre = (id: string) => `haben.elster-auftrag.${id}`;

// Pool: 10 Verbindungen. Auftrag und Sendesperre halten je eine; Arbeit und Statusabfragen brauchen weitere.
// Mehr Arbeit wird sofort abgelehnt, statt die HTTP-Anfrage auf eine freie Verbindung warten zu lassen.
const MAX_AUFTRAEGE = 2;

export const UNKLAR =
  "Der Server wurde während der Übermittlung neu gestartet. Ob ELSTER die Daten erhalten hat, ist unbekannt. Frag beim Empfänger nach, bevor du erneut sendest.";
const ABGEBROCHEN = "Der Server wurde während des Vorgangs neu gestartet. Bitte erneut versuchen.";

/** Womit ein Auftrag endet, dessen Echtübermittlung der Nutzer klären muss */
export interface UnklarerAusgang {
  message: string;
  /** Was ERiC dazu meldete; mit `ok` hat ELSTER die Daten angenommen */
  result: ElsterAntwort;
  /** Der Sendestand, ergänzt um die Antwort von ERiC */
  ciphertext: Buffer;
}

/*
 * Nitro-Plugins und SSR-Bundle haben je eine Kopie dieser Datei. Was beide teilen müssen, liegt deshalb wie in db/actor.ts auf
 * globalThis, und einen unklaren Ausgang erkennt jede an diesem Symbol statt an der Klasse.
 */
const AUSGANG = Symbol.for("haben.elsterUnklar");

/**
 * Beendet den Auftrag unklar statt als Fehler. Wer eine Echtübermittlung startet, reicht ihn unverändert durch: Umverpackt
 * gäbe er das Senden wieder frei.
 */
export class UnklarError extends UserError {
  readonly [AUSGANG]: UnklarerAusgang;

  constructor(ausgang: UnklarerAusgang, options?: ErrorOptions) {
    super(ausgang.message, options);
    this[AUSGANG] = ausgang;
  }
}

const unklarerAusgang = (error: unknown) => (error instanceof Error ? (error as Partial<UnklarError>)[AUSGANG] : undefined);

const KEY = Symbol.for("haben.elsterAuftrag");
const store = globalThis as {
  [KEY]?: { arbeitVon: AsyncLocalStorage<string>; aktiveAuftraege: Set<string>; offeneAbschluesse: Map<string, Abschluss> };
};
store[KEY] ??= { arbeitVon: new AsyncLocalStorage(), aktiveAuftraege: new Set(), offeneAbschluesse: new Map() };
/**
 * - `arbeitVon`: der Auftrag, zu dem die gerade laufende Arbeit gehört. Das Gateway hält an ihm fest, was es sendet
 *   (unklar.ts); fände es ihn nicht, wäre nach einem Neustart nichts zu klären.
 * - `aktiveAuftraege`: welche Arbeit hier noch läuft. Sonst schlösse die andere Kopie sie ab, wenn die Sperrverbindung weg ist.
 * - `offeneAbschluesse`: was noch nicht in der Datenbank steht. Scheitert das Speichern, holt `verwaisteAbschliessen` es nach.
 */
const { arbeitVon, aktiveAuftraege, offeneAbschluesse } = store[KEY];
export const laufenderAuftrag = (): string | undefined => arbeitVon.getStore();

/**
 * Startet `arbeit` im Hintergrund und gibt die ID des Auftrags zurück, sobald er angelegt ist. Läuft für `schluessel`
 * schon ein Auftrag mit demselben Vorgang, kommt dessen ID; mit einem anderen eine Meldung.
 */
export async function starteAuftrag<R>(options: { schluessel: string; vorgang: Vorgang; actor: string; arbeit: () => Promise<R> }): Promise<Auftrag<R>> {
  const { vorgang, actor } = options;
  // Nachrichtentexte können länger als ein Btree-Eintrag sein und gehören nicht nochmals ins Audit-Log.
  const schluessel = createHash("sha256").update(options.schluessel).digest("hex");
  await verwaisteAbschliessen({ schluessel });
  if (vorgang === "send") await alteUnklareMelden(schluessel, actor);
  const vorhanden = await laufender(schluessel, vorgang);
  if (vorhanden) return { auftrag: vorhanden };
  if (aktiveAuftraege.size >= MAX_AUFTRAEGE)
    throw new UserError("Es laufen bereits mehrere ELSTER-Vorgänge. Bitte warte ein Ergebnis ab und versuche es erneut.");

  const id = randomUUID();
  aktiveAuftraege.add(id);
  let ausfuehrungBegonnen = false;
  let gestartet = false;
  let angelegtMelden = (_fehler?: unknown) => {};
  const angelegt = new Promise<void>((resolve, reject) => {
    angelegtMelden = (fehler) => (fehler === undefined ? resolve() : reject(fehler));
  });
  const lauf = db.transaction(async (tx) => {
    ausfuehrungBegonnen = true;
    try {
      // Die Sperre steht, bevor jemand die Zeile sieht; lokal hält zusätzlich das Register die laufende Arbeit fest.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${sperre(id)}))`);
      await withActor(actor, (w) => w.insert(schema.elsterJobs).values({ id, key: schluessel, operation: vorgang }));
      gestartet = true;
      angelegtMelden();
      // Ein Fehler der Arbeit endet im Auftrag, nicht in der Transaktion: Sie hält nur die Sperre
      offeneAbschluesse.set(id, await arbeitVon.run(id, () => ausfuehren(options.arbeit)));
      await abschliessen(id, actor);
    } finally {
      aktiveAuftraege.delete(id);
    }
  });
  lauf.catch((error: unknown) => {
    // Die Transaktion kann vor der Arbeit enden (Verbindung weg). Erst das Ende der Arbeit räumt das Register auf.
    // Scheitert schon BEGIN, wird der Callback nie aufgerufen und muss hier ausgetragen werden.
    if (!ausfuehrungBegonnen) aktiveAuftraege.delete(id);
    if (gestartet) reportInternalError("ELSTER-Auftrag", error);
    else angelegtMelden(error);
  });

  try {
    await angelegt;
    return { auftrag: id };
  } catch (error) {
    if (!isUniqueViolation(error, "elster_jobs_running")) throw error;
    const vorhanden = await laufender(schluessel, vorgang);
    if (vorhanden) return { auftrag: vorhanden };
    throw new UserError("Der vorige Vorgang ist eben fertig geworden. Bitte erneut versuchen.");
  }
}

type Abschluss =
  | { status: "completed"; result: unknown; ciphertext: null }
  | { status: "error"; message: string; ciphertext: null }
  | ({ status: "unknown" } & UnklarerAusgang);

async function ausfuehren(arbeit: () => Promise<unknown>): Promise<Abschluss> {
  try {
    return { status: "completed", result: (await arbeit()) ?? null, ciphertext: null };
  } catch (error) {
    const ausgang = unklarerAusgang(error);
    if (ausgang) return { status: "unknown", ...ausgang };
    return { status: "error", message: userMessage(error) ?? reportInternalError("ELSTER-Auftrag", error), ciphertext: null };
  }
}

async function abschliessen(id: string, actor: string) {
  await withActor(actor, async (tx) => {
    const [stand] = await tx.select(STAND).from(schema.elsterJobs).where(eq(schema.elsterJobs.id, id)).for("update");
    if (stand) await endeSpeichern(tx, id, stand);
  });
  offeneAbschluesse.delete(id);
}

/** Der Auftrag, der für `schluessel` gerade läuft; ein zweiter Klick wartet auf ihn */
async function laufender(schluessel: string, vorgang: Vorgang): Promise<string | undefined> {
  const [row] = await db
    .select({ id: schema.elsterJobs.id, vorgang: schema.elsterJobs.operation })
    .from(schema.elsterJobs)
    .where(and(eq(schema.elsterJobs.key, schluessel), eq(schema.elsterJobs.status, "running")));
  if (!row) return undefined;
  if (row.vorgang !== vorgang) throw new UserError("Für diese Abgabe läuft gerade ein anderer Vorgang. Bitte warte sein Ergebnis ab.");
  return row.id;
}

/**
 * Unklare Echtübermittlungen von vor #2941 kennen weder ihre Sendesperre noch die gesendeten Werte und lassen sich nicht
 * klären: Der nächste Sendeversuch derselben Abgabe weist einmal darauf hin, erst ein weiterer sendet.
 */
async function alteUnklareMelden(schluessel: string, actor: string): Promise<void> {
  const [unklar] = await withActor(actor, (tx) =>
    tx
      .update(schema.elsterJobs)
      .set({ acknowledgedAt: new Date() })
      .where(
        and(
          eq(schema.elsterJobs.key, schluessel),
          eq(schema.elsterJobs.status, "unknown"),
          isNull(schema.elsterJobs.acknowledgedAt),
          isNull(schema.elsterJobs.lockKey),
        ),
      )
      .returning({ createdAt: schema.elsterJobs.createdAt }),
  );
  if (!unklar) return;
  throw new UserError(
    `Die Übermittlung vom ${unklar.createdAt.toLocaleString("de-DE", { timeZone: "Europe/Berlin" })} brach mit einem Neustart des Servers ab. Ob ELSTER die Daten erhalten hat, ist unbekannt. Frag beim Finanzamt nach; ist sie nicht angekommen, sende erneut.`,
  );
}

/** Was am laufenden Auftrag schon in der Datenbank steht */
const STAND = { protokolliert: sql<boolean>`${schema.elsterJobs.result} is not null`, uebergeben: schema.elsterJobs.handedOverAt };
type Stand = { protokolliert: boolean; uebergeben: Date | null };

/** Was aus einem Auftrag wurde, dessen Prozess nicht mehr lebt */
const verwaistAls = (auftrag: Stand) => {
  if (auftrag.protokolliert) return { status: "completed" as const };
  if (auftrag.uebergeben) return { status: "unknown" as const, message: UNKLAR };
  return { status: "error" as const, message: ABGEBROCHEN };
};

/**
 * Speichert, womit der Auftrag endet. Steht das Protokoll schon, ging nur die Antwort der Datenbank darauf verloren: Dann gibt
 * es nichts zu klären, auch wenn die Arbeit deshalb scheiterte.
 */
function endeSpeichern(tx: Tx, id: string, stand: Stand) {
  const abschluss = offeneAbschluesse.get(id);
  const ende = !abschluss || (abschluss.status === "unknown" && stand.protokolliert) ? verwaistAls(stand) : abschluss;
  return tx
    .update(schema.elsterJobs)
    .set({ ...ende, finishedAt: new Date() })
    .where(eq(schema.elsterJobs.id, id));
}

/**
 * Schließt laufende Aufträge ab, deren Prozess nicht mehr lebt: Echtübermittlungen, die ERiC schon hatte, als unklar, alles
 * andere als Fehler. Ohne Filter alle (Scheduler); gibt die Zahl zurück.
 */
export async function verwaisteAbschliessen({
  schluessel,
  id,
  sendesperren,
}: {
  schluessel?: string;
  id?: string;
  sendesperren?: string[];
} = {}): Promise<number> {
  const laufende = await db
    .select({ id: schema.elsterJobs.id })
    .from(schema.elsterJobs)
    .where(
      and(
        eq(schema.elsterJobs.status, "running"),
        schluessel ? eq(schema.elsterJobs.key, schluessel) : undefined,
        id ? eq(schema.elsterJobs.id, id) : undefined,
        sendesperren ? inArray(schema.elsterJobs.lockKey, sendesperren) : undefined,
      ),
    );
  let verwaist = 0;
  for (const auftrag of laufende) {
    // Eine verlorene Datenbankverbindung beendet weder die App noch den ERiC-Worker.
    if (aktiveAuftraege.has(auftrag.id)) continue;
    const geschlossen = await withActor(SYSTEM, async (tx) => {
      // Lokale Arbeit ist ausgeschlossen; die Sperre schützt noch laufende Verbindungen. Der Status wird erneut geprüft.
      const [{ frei } = { frei: false }] = await tx.execute<{ frei: boolean }>(sql`select pg_try_advisory_xact_lock(hashtext(${sperre(auftrag.id)})) as frei`);
      if (!frei) return 0;
      const [stand] = await tx
        .select(STAND)
        .from(schema.elsterJobs)
        .where(and(eq(schema.elsterJobs.id, auftrag.id), eq(schema.elsterJobs.status, "running")))
        .for("update");
      if (!stand) return 0;
      await endeSpeichern(tx, auftrag.id, stand);
      return 1;
    });
    if (geschlossen) offeneAbschluesse.delete(auftrag.id);
    verwaist += geschlossen;
  }
  return verwaist;
}

/** Stand eines Auftrags für die Oberfläche; ein verwaister wird dabei abgeschlossen */
export async function auftragStand(id: string): Promise<AuftragStand> {
  await verwaisteAbschliessen({ id });
  const [row] = await db.select().from(schema.elsterJobs).where(eq(schema.elsterJobs.id, id));
  if (!row) throw new UserError("Der Vorgang ist nicht bekannt.");
  if (row.status === "running") return { status: "laeuft" };
  if (row.status === "completed") return { status: "fertig", ergebnis: row.result as object | null };
  return { status: row.status === "unknown" ? "unklar" : "fehler", meldung: row.message ?? ABGEBROCHEN };
}
