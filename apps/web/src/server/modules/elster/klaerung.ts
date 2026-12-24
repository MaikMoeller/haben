import type { ElsterResult } from "@haben/elster";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { EINGANG_BESTAETIGT, NACHWEIS_MAX, NACHWEIS_MIN } from "../../../lib/elster.ts";
import type { ElsterAntwort } from "./auftrag.ts";
import { mitSendesperre } from "./elster-gateway.ts";
import { type Abgabeart, type AbgabeName, nurNachtragen, type Sendestand, sendestandLesen, ungeklaert } from "./unklar.ts";

export const klaerungSchema = z.object({
  id: z.uuid(),
  ergebnis: z.enum(["angekommen", "nicht-angekommen"]),
  nachweis: z
    .string()
    .trim()
    .min(NACHWEIS_MIN, `Trag als Nachweis mindestens ${NACHWEIS_MIN} Zeichen ein.`)
    .max(NACHWEIS_MAX, `Der Nachweis hat höchstens ${NACHWEIS_MAX} Zeichen.`),
});

export type Klaerung = z.output<typeof klaerungSchema>;

/** Je Art, wie ihr gesendeter Stand festgeschrieben wird; der Typ verlangt jede Art */
export type Abgabearten = { [A in AbgabeName]: Abgabeart<never, A> };

/** Anstelle der fehlenden Antwort von ERiC. Angekommen mit Transferticket und Protokoll, soweit Haben sie hat */
function ergebnisLautNachweis({ ergebnis, nachweis }: Klaerung, transferTicket: string | null, beleg: Sendestand["beleg"]): ElsterResult {
  if (ergebnis === "nicht-angekommen") return { ok: false, code: -1, message: `Nicht angekommen: ${nachweis}`, responseXml: "", serverResponseXml: "" };
  return {
    ok: true,
    code: 0,
    message: `${EINGANG_BESTAETIGT}: ${nachweis}`,
    responseXml: beleg?.responseXml ?? "",
    serverResponseXml: beleg?.serverResponseXml ?? "",
    ...(transferTicket ? { transferTicket } : {}),
    ...(beleg?.pdf ? { pdf: Buffer.from(beleg.pdf, "base64") } : {}),
  };
}

interface Offen {
  ciphertext: Uint8Array;
  am: Date;
  antwort: ElsterAntwort | null;
}

/**
 * Protokolliert den gespeicherten Stand, wie es nach dem Senden geschehen wäre, und schreibt eine angekommene Abgabe fest.
 * Ein nicht lesbarer Stand hält das Freigeben nicht auf, sonst bliebe die Abgabe für immer gesperrt.
 */
async function nachtragen(tx: Tx, abgaben: Abgabearten, klaerung: Klaerung, { ciphertext, am, antwort }: Offen) {
  const stand = sendestandLesen(ciphertext);
  if (klaerung.ergebnis === "nicht-angekommen" && nurNachtragen(antwort, ciphertext)) {
    throw new UserError("ELSTER hat die Daten angenommen, erneut gesendet wären sie doppelt. Lade die Seite neu und trag die Übermittlung nach.");
  }
  if (!stand && klaerung.ergebnis === "angekommen") {
    throw new UserError(
      "Haben kann den gesendeten Inhalt nicht mehr entschlüsseln. Wähle „Nicht angekommen“, nenne den Eingang im Nachweis und vermerke die Abgabe danach als außerhalb von Haben abgegeben.",
    );
  }
  if (!stand) return "Der Versuch fehlt im Verlauf, weil sich der gesendete Inhalt nicht mehr entschlüsseln lässt.";
  const { art, xml, daten, beleg } = stand;
  const result = ergebnisLautNachweis(klaerung, antwort?.transferTicket ?? null, beleg);
  const hinweis = await abgaben[art].protokollieren(tx, { vorgang: "send", result, xml, daten: daten as never, am });
  return hinweis ?? null;
}

/**
 * Klärt eine unklare Übermittlung (#2941) und trägt sie mit den Werten und dem XML von damals im Verlauf nach; gesendet wird
 * nichts. „Angekommen“ schreibt die Abgabe fest, „nicht angekommen“ gibt das Senden frei. Beides steht mit Nutzer, Zeit und
 * Nachweis im Audit-Log. Unter der Sendesperre der Abgabe, damit nicht zwei Tabs verschieden antworten.
 */
export async function klaereUebermittlung(actor: string, klaerung: Klaerung, abgaben: Abgabearten): Promise<string | null> {
  const { id, ergebnis, nachweis } = klaerung;
  const j = schema.elsterJobs;
  const [auftrag] = await db.select({ sperre: j.lockKey }).from(j).where(eq(j.id, id));
  if (!auftrag?.sperre) throw new UserError("Diese Übermittlung ist nicht bekannt.");
  return mitSendesperre(auftrag.sperre, () =>
    withActor(actor, async (tx) => {
      const [offen] = await tx
        .select({ ciphertext: j.ciphertext, am: j.handedOverAt, result: j.result })
        .from(j)
        .where(and(eq(j.id, id), ungeklaert))
        .for("update");
      if (!offen?.ciphertext || !offen.am) throw new UserError("Diese Übermittlung ist schon geklärt. Lade die Seite neu.");
      const { ciphertext, am } = offen;
      const hinweis = await nachtragen(tx, abgaben, klaerung, { ciphertext, am, antwort: offen.result as ElsterAntwort | null });
      await tx
        .update(j)
        .set({
          acknowledgedAt: new Date(),
          clarification: ergebnis === "angekommen" ? "received" : "not_received",
          clarificationNote: nachweis,
          ciphertext: null,
        })
        .where(eq(j.id, id));
      return hinweis;
    }),
  );
}
