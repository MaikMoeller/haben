import { TEST_HERSTELLER_ID, type ElsterClient, type ElsterResult } from "@haben/elster";
import { desc, eq, sql } from "drizzle-orm";
import { decrypt } from "../../crypto.ts";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import { sperrPlaetze } from "../../db/sperr-platz.ts";
import { UserError } from "../../errors.ts";
import { recordElsterSubmission } from "../../metriken.ts";
import { type Abgabeart, nichtGespeichert, ohneBestaetigung, type Sendestand, sendestandErledigt, sendestandSpeichern, unklareAblehnen } from "./unklar.ts";

/*
 * ELSTER-Gateway (#81): alles, was jede Übermittlung an die Finanzverwaltung braucht, an einer Stelle.
 *
 * - Zugang: Mit ERiC nur mit eigener Hersteller-ID, auch zum Prüfen und Testen (ERiC sperrt die Test-Hersteller-ID 74931);
 *   der simulierte Client prüft und testet ohne sie mit 74931 und übermittelt nie echt.
 * - Signatur: aktives Zertifikat und PIN, eingegeben oder gespeichert.
 * - Sendesperre: Eine Echtübermittlung desselben Vorgangs läuft nie zweimal gleichzeitig. Wo der Vorgang einen Status hat
 *   (Voranmeldung, Jahreserklärung), sieht der zweite Aufruf danach „bereits gesendet“; Nachrichten und Anträge ohne
 *   Status laufen nacheinander, gesendet werden sie dann zweimal.
 * - Protokoll: Jeder Versuch wird gespeichert; scheitert das nach erfolgter Echtübermittlung, bleibt der Nachweis am Auftrag
 *   und im Server-Log.
 * - Unklare Übermittlungen: Endete der Server oder ERiC beim Senden ohne Antwort oder fehlt nur das Protokoll, sperrt das die
 *   Abgabe, bis der Nutzer es klärt (unklar.ts).
 *
 * Die Bestätigung der Datenschutzhinweise prüft der Client selbst bei jedem Aufruf (elster.ts, mitDatenschutzPruefung).
 * Voranmeldung, Jahreserklärungen, Nachrichten, Bankverbindung und Postfach nutzen das Gateway.
 */

export { PRODUKT_VERSION } from "@haben/elster";

export class ElsterGatewayError extends UserError {}

/** validate: nur prüfen; test: Testübermittlung; send: echt */
export type ElsterVorgang = "validate" | "test" | "send";

/** Wie der Vorgang in Meldungen heißt, im Wortlaut der Oberfläche (ElsterSubmit.tsx) */
export interface Bezeichnung {
  /** „Zum Senden fehlt die eigene Hersteller-ID“ */
  zum: "Senden" | "Abrufen" | "Prüfen";
  /** „Ohne ERiC ist keine Echtübermittlung möglich; …“ */
  ohneEric: string;
}

export const UEBERMITTLUNG: Bezeichnung = {
  zum: "Senden",
  ohneEric: "Ohne ERiC ist keine Echtübermittlung möglich; Prüfen und Testübermittlung laufen nur simuliert.",
};
export const ABRUF: Bezeichnung = {
  zum: "Abrufen",
  ohneEric: "Ohne ERiC ist kein echter Abruf möglich; der Testabruf läuft nur simuliert.",
};
/** Nur lokal prüfen, ohne Übermittlung („Formate mit ERiC prüfen“); ohneEric greift dabei nie (nur bei „send“) */
export const PRUEFEN: Bezeichnung = { ...UEBERMITTLUNG, zum: "Prüfen" };
export const SENDEN: Bezeichnung = {
  zum: "Senden",
  ohneEric: "Ohne ERiC ist kein echtes Senden möglich; Prüfen und Testübermittlung laufen nur simuliert.",
};

export async function loadActiveCertificate() {
  const [row] = await db
    .select()
    .from(schema.elsterCertificates)
    .where(eq(schema.elsterCertificates.active, true))
    .orderBy(desc(schema.elsterCertificates.uploadedAt))
    .limit(1);
  return row ?? null;
}

export interface Zugang {
  test: boolean;
  herstellerId: string;
}

/** Prüft, ob der Vorgang mit diesem Client und dieser Hersteller-ID möglich ist */
export function zugang(client: ElsterClient, vorgang: ElsterVorgang, herstellerId: string | undefined, bezeichnung: Bezeichnung = UEBERMITTLUNG): Zugang {
  const test = vorgang !== "send";
  if (isSimulated(client)) {
    // Der simulierte Client sendet nichts; eine „Echtübermittlung“ würde sonst festschreiben, ohne dass etwas beim Finanzamt ist
    if (!test) throw new ElsterGatewayError(bezeichnung.ohneEric);
    return { test, herstellerId: herstellerId || TEST_HERSTELLER_ID };
  }
  // „Nur mit der eigenen Hersteller-ID können XML-Datensätze vom ERiC und von ELSTER verarbeitet werden“, auch Testfälle
  // (ERiC-Entwicklerhandbuch 44.3.6.0, Kap. 6.5.3 und 10.1.1). Abgelehnt vor ERiC, also auch nicht im Verlauf.
  if (!herstellerId) throw new ElsterGatewayError(`Zum ${bezeichnung.zum} fehlt die eigene Hersteller-ID (ELSTER_HERSTELLER_ID).`);
  return { test, herstellerId };
}

export const isSimulated = (client: ElsterClient) => "isFake" in client && Boolean((client as { isFake?: boolean }).isFake);

/**
 * Zertifikat und PIN zum Signieren. Ohne eingegebene PIN gilt die gespeicherte, wenn `gespeichertePin` erlaubt ist
 * (Postfach; die Oberfläche zeigt das im PIN-Feld an).
 */
export async function signatur(options: { pin?: string; gespeichertePin?: boolean }): Promise<{ pfx: Uint8Array; pin: string }> {
  if (!options.pin && !options.gespeichertePin) throw new ElsterGatewayError("Die Zertifikats-PIN fehlt.");
  const certificate = await loadActiveCertificate();
  if (!certificate) throw new ElsterGatewayError("Es ist kein ELSTER-Zertifikat hinterlegt.");
  const pin = options.pin || (options.gespeichertePin && certificate.pinCiphertext ? new TextDecoder().decode(decrypt(certificate.pinCiphertext)) : "");
  if (!pin) throw new ElsterGatewayError("Die Zertifikats-PIN fehlt.");
  return { pfx: decrypt(certificate.ciphertext), pin };
}

/**
 * Echtübermittlung unter Sperre: Ein zweiter Aufruf (Doppelklick) wartet, bis der erste protokolliert ist,
 * und prüft den Status erst danach. Solange eine frühere Übermittlung unklar ist, lehnt er ab (#2941).
 */
export async function underSendLock<T>(key: string, vorgang: ElsterVorgang, work: () => Promise<T>): Promise<T> {
  if (vorgang !== "send") return work();
  return mitSendesperre(key, async () => {
    await unklareAblehnen(key);
    return work();
  });
}

// Getrennt, damit ein langer ERiC-Lauf keine Rechnung oder Mahnung per Mail aufhält und ein langsamer Mailserver keine Abgabe
const mitAbgabePlatz = sperrPlaetze(3);
const mitVersandPlatz = sperrPlaetze(3);

/**
 * Die Sendesperre allein, für das Klären. Weil sie neben der Arbeit eine eigene Verbindung belegt, gibt es dafür nur wenige
 * Plätze (`sperrPlaetze`); unter der Sperre keine zweite nehmen, sonst warten die Plätze aufeinander.
 */
export const mitSendesperre = <T>(key: string, work: () => Promise<T>): Promise<T> => mitAbgabePlatz(() => unterSperre(key, work));

/** Dieselbe Sperre für den Versand einer Rechnung (#3589) oder Mahnung (#3562) per Mail, mit eigenen Plätzen */
export const mitVersandsperre = <T>(key: string, work: () => Promise<T>): Promise<T> => mitVersandPlatz(() => unterSperre(key, work));

/**
 * Die Transaktion hält nur die Sperre, gearbeitet wird auf anderen Verbindungen: Das Protokoll einer erfolgten Übermittlung
 * darf nicht mit einem späteren Fehler zurückgerollt werden.
 */
async function unterSperre<T>(key: string, work: () => Promise<T>): Promise<T> {
  let arbeit: Promise<T> | undefined;
  let sperrFehler: unknown;
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
      if (sperrFehler) throw sperrFehler;
      arbeit = work();
      return arbeit;
    });
  } catch (error) {
    sperrFehler = error;
    // Die Transaktion hält nur die Sperre. Ein Verbindungsfehler beendet bereits gestartetes ERiC nicht:
    // Sein Ergebnis samt Protokoll muss abgewartet werden, bevor der Auftrag weitere Starts freigibt (#1300).
    if (arbeit) return arbeit;
    throw error;
  }
}

/** Protokolliert einen Versuch. Scheitert das nach erfolgter Echtübermittlung, bleibt der Nachweis am Auftrag und im Server-Log. */
export async function protocolSubmission<T>(vorgang: ElsterVorgang, result: ElsterResult, stand: Sendestand, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (vorgang !== "send" || !result.ok) throw error;
    // Gewollte Ausnahme von der Regel, keine Daten ins Log zu schreiben (architektur.md): der Nachweis der Übermittlung.
    // Der Filter maskiert IBANs auch hier; der Nachweis ist das Transferticket.
    console.error("ELSTER: Echtübermittlung erfolgt, Protokoll nicht gespeichert", { transferTicket: result.transferTicket, requestXml: stand.xml, error });
    throw nichtGespeichert(result, stand, error);
  }
}

export interface Uebermittlung<T> {
  /** Wer sendet, für das Audit-Log */
  actor: string;
  /** Schlüssel der Sendesperre (`SPERRE`) */
  sperre: string;
  vorgang: ElsterVorgang;
  herstellerId: string | undefined;
  pin?: string;
  gespeichertePin?: boolean;
  bezeichnung?: Bezeichnung;
  /** Unter der Sperre, vor dem Senden: Zustand prüfen (z. B. schon gesendet?) und das XML bauen */
  vorbereiten: (zugang: Zugang) => Promise<{ xml: string; daten: T }>;
  /** Protokoll speichern, bei Erfolg auch den Vorgang festschreiben; `daten` ist, was `vorbereiten` liefert */
  abgabe: Abgabeart<T>;
  /** Druck des Protokoll-PDF (Standard: ja) */
  print?: boolean;
}

/** Zählt die Antwort von ERiC für /api/metrics, nur das Ergebnis; ein Absturz des Workers zählt als Fehler, eine fehlende PIN nicht */
async function ericAntwort(vorgang: ElsterVorgang, call: () => Promise<ElsterResult>): Promise<ElsterResult> {
  let result: ElsterResult;
  try {
    result = await call();
  } catch (error) {
    if (!(error instanceof UserError)) recordElsterSubmission(vorgang, false);
    throw error;
  }
  recordElsterSubmission(vorgang, result.ok);
  return result;
}

/** Ganzer Ablauf einer Übermittlung: Sperre, Zugang, XML, Prüfen oder Senden, Protokoll; `hinweis` kommt aus dem Festschreiben */
export function uebermitteln<T>(client: ElsterClient, u: Uebermittlung<T>): Promise<ElsterResult & { hinweis: string | null }> {
  const { actor, vorgang, abgabe } = u;
  return underSendLock(u.sperre, vorgang, async () => {
    const z = zugang(client, vorgang, u.herstellerId, u.bezeichnung);
    const { xml, daten } = await u.vorbereiten(z);
    const unterschrift = vorgang === "validate" ? null : await signatur({ pin: u.pin, gespeichertePin: u.gespeichertePin });
    const stand: Sendestand = { art: abgabe.art, xml, daten };
    if (vorgang === "send") await sendestandSpeichern(actor, u.sperre, abgabe.titel(daten), stand);
    const result = await ericAntwort(vorgang, () =>
      unterschrift
        ? client.send(xml, unterschrift.pfx, unterschrift.pin, { test: z.test, ...(u.print === false ? { print: false } : {}) })
        : client.validate(xml),
    );
    if (vorgang === "send" && result.unklar) throw ohneBestaetigung(result, stand);
    const hinweis = await protocolSubmission(vorgang, result, stand, () =>
      withActor(actor, async (tx) => {
        const ausFestschreiben = await abgabe.protokollieren(tx, { vorgang, result, xml, daten, am: new Date() });
        if (vorgang === "send") await sendestandErledigt(tx, result);
        return ausFestschreiben ?? null;
      }),
    );
    return { ...result, hinweis };
  });
}
