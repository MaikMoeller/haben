import { count, desc } from "drizzle-orm";
import { rateLimitKey } from "@speicherstadt/auth-security/ip";
import { ebayZugangSchema } from "@haben/import";
import { db, schema } from "../../db/index.ts";
import { withActor } from "../../db/actor.ts";
import { decrypt } from "../../crypto.ts";
import { env } from "../../env.ts";
import { readBodyLimited } from "../../body-limit.ts";
import { clientIp } from "../../client-ip.ts";
import { challengeAntwort, pruefeLoeschmeldung, type Loeschmeldung } from "./ebay-loeschung-protokoll.ts";
import { loeschSchluesselClient } from "./ebay-loeschung-schluessel.ts";
import { ebayEmpfangEinrichtung, ebayEmpfangsverbindung } from "./ebay-loeschung-einrichtung.ts";

/** Je Zugang ein eigener Schlüsselcache, nur der zuletzt genutzte bleibt: frühere App-Schlüssel gelten nicht weiter. */
const schluesselClients = new Map<string, ReturnType<typeof loeschSchluesselClient>>();

/** Auch der Schlüsselcache gehört zur gewählten App und Umgebung. Keine Zugangsdaten an die Oberfläche geben. */
function schluesselFuer(row: typeof schema.pspConnections.$inferSelect) {
  const zugangskennung = JSON.stringify([row.id, row.ciphertext.toString("base64"), row.config, env().EBAY_API_URL, env().EBAY_TOKEN_URL]);
  const vorhanden = schluesselClients.get(zugangskennung);
  if (vorhanden) return vorhanden;
  const neu = loeschSchluesselClient(
    async () => {
      const zugang = ebayZugangSchema.parse(JSON.parse(decrypt(row.ciphertext).toString("utf8")));
      return { clientId: zugang.clientId, clientSecret: zugang.clientSecret, sandbox: (row.config as { sandbox?: boolean }).sandbox === true };
    },
    fetch,
    { apiUrl: env().EBAY_API_URL, tokenUrl: env().EBAY_TOKEN_URL },
  );
  schluesselClients.clear();
  schluesselClients.set(zugangskennung, neu);
  return neu;
}

/** Die Verbindung, sonst der Status: fehlt sie, ist der Empfang nicht eingerichtet (404), ein Datenbankfehler ist vorübergehend (503). */
function empfangsverbindungOderStatus() {
  return ebayEmpfangsverbindung().then(
    ({ verbindung }) => verbindung ?? 404,
    () => 503,
  );
}

export async function speichereLoeschmeldung(meldung: Loeschmeldung) {
  await withActor("system:ebay-kontoloeschung", (tx) =>
    tx
      .insert(schema.ebayDeletionNotifications)
      .values({
        id: meldung.id,
        eventAt: meldung.eventAt,
        result: "keine_kaeuferdaten_finanzaufbewahrung",
      })
      .onConflictDoNothing(),
  );
}

/** Das Ergebnis gilt für den Finanzabruf, nicht für manuell angelegte Kontakte oder andere Anwendungen. */
export async function ebayLoeschmeldungen() {
  const einrichtung = await ebayEmpfangEinrichtung();
  const [gesamt] = await db.select({ n: count() }).from(schema.ebayDeletionNotifications);
  const rows = await db.select().from(schema.ebayDeletionNotifications).orderBy(desc(schema.ebayDeletionNotifications.receivedAt)).limit(100);
  return {
    ...einrichtung,
    anzahl: gesamt!.n,
    meldungen: rows.map((r) => ({
      id: r.id,
      eventAt: r.eventAt.toISOString(),
      receivedAt: r.receivedAt.toISOString(),
      processedAt: r.processedAt.toISOString(),
      ergebnis: "Keine Käuferdaten importiert; Finanzdaten nach § 147 AO aufbewahren.",
    })),
  };
}

/** Keine Sitzung: Authentizität ausschließlich über eBays Signatur. Ohne vollständige Konfiguration und auf ungültig geformte Anfragen 404. */
export async function empfangeEbayLoeschung(request: Request, key?: (kid: string, ip: string) => Promise<string>) {
  const e = env();
  const headers = { "cache-control": "no-store" };
  const antwort = (text: string | null, status: number) => new Response(text, { status, headers });
  if (!e.EBAY_DELETION_URL || !e.EBAY_DELETION_TOKEN) return antwort(null, 404);
  // Erst Methode, Challenge und Header prüfen, dann die Datenbank: Ungültige Anfragen kosten keine Abfrage und bekommen
  // 404 wie ein nicht eingerichteter Empfang, damit niemand von außen erfährt, ob URL und Prüf-Token gesetzt sind.
  if (request.method === "GET") {
    const challenge = new URL(request.url).searchParams.get("challenge_code");
    if (!challenge || challenge.length > 1024) return antwort(null, 404);
    const verbindung = e.EBAY_DELETION_SETUP ? null : await empfangsverbindungOderStatus();
    if (typeof verbindung === "number") return antwort(null, verbindung);
    return Response.json({ challengeResponse: challengeAntwort(challenge, e.EBAY_DELETION_TOKEN, e.EBAY_DELETION_URL) }, { headers });
  }
  const signature = request.headers.get("x-ebay-signature") ?? "";
  const json = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() === "application/json";
  if (e.EBAY_DELETION_SETUP || request.method !== "POST" || !json || !signature || signature.length > 4096) return antwort(null, 404);
  const verbindung = await empfangsverbindungOderStatus();
  if (typeof verbindung === "number") return antwort(null, verbindung);
  if (e.HABEN_READONLY) return antwort(null, 503);
  const bytes = await readBodyLimited(request, 32_768);
  if (!bytes) return antwort(null, 413);
  try {
    const ip = rateLimitKey(clientIp(request) ?? "") ?? "unbekannt";
    const ladeSchluessel = key ?? schluesselFuer(verbindung);
    const meldung = await pruefeLoeschmeldung(new TextDecoder().decode(bytes), signature, (kid) => ladeSchluessel(kid, ip));
    if (!meldung) return antwort(null, 412);
    await speichereLoeschmeldung(meldung);
    // Erst nach dauerhafter Dokumentation des Ergebnisses bestätigen. Keine Buchung oder Löschung auslösen.
    return antwort(null, 204);
  } catch (error) {
    if (error instanceof Error && error.message === "eBay-Schlüsselabruf je IP begrenzt.")
      return new Response(null, { status: 429, headers: { ...headers, "retry-after": "60" } });
    return antwort(null, 503);
  }
}
