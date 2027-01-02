import type { Kontenrahmen } from "@haben/core";
import { z } from "zod";
import { db, type Tx } from "../../db/index.ts";
import { userMessage } from "../../errors.ts";
import { datumGesperrt, type Posting, vorschauZeilen, type VorschauZeile } from "../buchhaltung/index.ts";
import { betroffeneAnzahlungen, steuerUmbuchungen } from "./advance-vat.ts";
import { loadAdvanceVatPlan } from "./advance-vat-plan.ts";
import { reductionProblem } from "./correction-checks.ts";
import { type Aufhebung, aufhebungsBuchungen } from "./fremdkorrektur-aufhebung.ts";
import { bereiteKorrekturVor, foreignCorrectionSchema, leseKorrektur } from "./fremdkorrektur-uebernommen.ts";
import { bereiteKorrekturVorStartVor, korrekturVorStartSchema, leseKorrekturVorStart, type StartInHaben } from "./fremdkorrektur-vor-start.ts";
import { bereiteRechnungVor, eRechnungZurUebernahme, rechnungsUmsatzgrenze } from "./fremdrechnung.ts";
import { foreignInvoiceSchema, rechnungsAngaben } from "./fremdrechnung-eingabe.ts";
import { bereiteStornoVor, foreignCancellationSchema, leseStorno } from "./fremdstorno.ts";
import { InvoiceError } from "./invoice-error.ts";
import { rechnungsBuchungen } from "./invoice-replacement-posting.ts";
import type { Invoice } from "./invoices.ts";
import { rechnungKost1Gewichte } from "./rechnung-kost1.ts";
import { gedachterBeleg, type TakenOverInvoice } from "./rechnung-uebernehmen.ts";
import { rechnungskostenstellenAusBestand } from "./rechnungs-kostenstellen.ts";
import { UmsatzgrenzeError, type UmsatzStand } from "./umsatzgrenze.ts";

/*
 * „So wird gebucht“ beim Übernehmen aus einem Fremdsystem (#3743): die Buchungen, mit denen Haben Rechnung, Storno oder
 * Korrektur buchen würde, aus dem Stand des Formulars. Dieselben Prüfungen wie beim Übernehmen (bereite…Vor) und dieselbe
 * Rechnung wie beim Buchen (rechnungsBuchungen, steuerUmbuchungen), auf einem gedachten Beleg statt eines gespeicherten.
 * Die Transaktion liest nur: Sie sperrt nichts, setzt keinen Nummernkreis hoch und schreibt nichts.
 */

export const UEBERNAHME_ARTEN = ["rechnung", "storno", "korrektur", "vorstart"] as const;
export type UebernahmeArt = (typeof UEBERNAHME_ARTEN)[number];

export interface UebernahmeBuchung {
  /** Buchungstag, ISO */
  datum: string;
  /** Buchungstext wie im Journal */
  titel: string;
  zeilen: VorschauZeile[];
}

export type Uebernahmevorschau =
  | {
      kontenrahmen: Kontenrahmen;
      buchungen: UebernahmeBuchung[];
      /** Was beim Übernehmen noch gefragt wird, etwa zur Kleinunternehmergrenze */
      hinweis: string | null;
    }
  | { problem: string };

interface Abhaengigkeiten {
  umsatzStand: UmsatzStand;
  startInHaben: StartInHaben;
}

type Datei = { bytes: Uint8Array; filename: string; mimeType: string };

interface Uebernahme {
  beleg: TakenOverInvoice;
  corrects?: Invoice;
  description: string;
  aufhebung?: Aufhebung | null;
  hinweis?: string | null;
}

export async function uebernahmeVorschau(art: UebernahmeArt, raw: unknown, file: Datei, deps: Abhaengigkeiten): Promise<Uebernahmevorschau> {
  try {
    const vorbereiten = await vorbereitung(art, raw, file, deps);
    return await db.transaction(async (tx) => buchungenDer(tx, await vorbereiten(tx)), { accessMode: "read only" });
  } catch (error) {
    // Nur ein Fachfehler wird zum Grund; ein Programmfehler soll nicht als Grund in der Vorschau verschwinden
    const problem = error instanceof z.ZodError ? angabenProblem(error) : userMessage(error);
    if (problem === undefined) throw error;
    return { problem };
  }
}

const angabenProblem = (error: z.ZodError) =>
  error.issues.some((issue) => issue.path[0] === "contactId") ? "Der Kunde fehlt." : "Die Angaben sind noch unvollständig.";

/** Liest die Datei außerhalb der Transaktion; zurück kommt, was darin je Weg zu prüfen und zusammenzustellen ist */
async function vorbereitung(art: UebernahmeArt, raw: unknown, file: Datei, deps: Abhaengigkeiten): Promise<(tx: Tx) => Promise<Uebernahme>> {
  if (art === "rechnung") {
    const parsed = foreignInvoiceSchema.parse(raw);
    const xml = await eRechnungZurUebernahme(parsed, file);
    const angaben = rechnungsAngaben(parsed, file.bytes, xml);
    return async (tx) => {
      const grenze = merkeUmsatzgrenze(rechnungsUmsatzgrenze(tx, angaben, deps.umsatzStand));
      const vorbereitet = await bereiteRechnungVor(tx, angaben, { xml, umsatzgrenze: grenze.pruefe, sperren: false });
      return { ...vorbereitet, hinweis: grenze.hinweis() };
    };
  }
  if (art === "storno") {
    const input = foreignCancellationSchema.parse(raw);
    const read = await leseStorno(file);
    return (tx) => bereiteStornoVor(tx, input, read, file.bytes, false);
  }
  if (art === "korrektur") {
    const input = foreignCorrectionSchema.parse(raw);
    const read = await leseKorrektur(file);
    return (tx) => bereiteKorrekturVor(tx, input, read, file.bytes, false);
  }
  const input = korrekturVorStartSchema.parse(raw);
  const read = await leseKorrekturVorStart(file);
  return (tx) => bereiteKorrekturVorStartVor(tx, input, read, file.bytes, deps.startInHaben);
}

/** Die Rückfrage zur Kleinunternehmergrenze verhindert nichts: Sie kommt erst beim Übernehmen, hier nur als Hinweis */
function merkeUmsatzgrenze(pruefen: ReturnType<typeof rechnungsUmsatzgrenze>) {
  const gefragt: true[] = [];
  return {
    async pruefe(company: Parameters<typeof pruefen>[0]) {
      try {
        await pruefen(company);
      } catch (error) {
        if (!(error instanceof UmsatzgrenzeError)) throw error;
        gefragt.push(true);
      }
    },
    hinweis: () => (gefragt.length > 0 ? "Beim Übernehmen fragt Haben noch nach der Kleinunternehmergrenze." : null),
  };
}

async function buchungenDer(tx: Tx, { beleg, corrects, description, hinweis, aufhebung }: Uebernahme): Promise<Uebernahmevorschau> {
  const gedacht = await gedachterBeleg(tx, beleg);
  const { invoice, lines } = gedacht;
  if (corrects) {
    const grenze = await reductionProblem(invoice, corrects, tx, lines, Boolean(aufhebung));
    if (grenze) throw new InvoiceError(`${grenze}.`);
  }
  const zugeordnet = await rechnungskostenstellenAusBestand(tx, invoice, beleg.totals, lines);
  const buchungen: Posting[] = await rechnungsBuchungen(tx, invoice, beleg.totals, beleg.company, corrects, description, zugeordnet?.positionen);
  buchungen.push(...(await umbuchungen(tx, gedacht, beleg)));
  if (corrects && aufhebung) buchungen.push(...aufhebungsBuchungen(corrects, aufhebung, beleg.company.kontenrahmen));
  const angezeigt: UebernahmeBuchung[] = [];
  for (const { date, description: titel, lines: zeilen, sourceType, zurAltbuchung } of buchungen) {
    const gesperrt = await datumGesperrt(tx, beleg.company, date, zurAltbuchung);
    if (gesperrt) return { problem: gesperrt };
    angezeigt.push({ datum: date, titel, zeilen: await vorschauZeilen(tx, beleg.company, date, sourceType, zeilen) });
  }
  return { kontenrahmen: beleg.company.kontenrahmen, buchungen: angezeigt, hinweis: hinweis ?? null };
}

/** Was withAdvanceVatChange beim Anlegen des Belegs zusätzlich bucht: Steuer auf Anzahlungen und bis zur Rückzahlung, Abgrenzung */
async function umbuchungen(tx: Tx, { entwurf, invoice, lines, erloese }: Awaited<ReturnType<typeof gedachterBeleg>>, beleg: TakenOverInvoice) {
  const neu = { invoice, lines, totals: beleg.totals };
  const postings: Posting[] = [];
  for (const original of await betroffeneAnzahlungen(tx, entwurf)) {
    const eigener = original.id === invoice.id;
    // Vor dem Anlegen gibt es zum neuen Beleg selbst noch keinen Plan
    const before = eigener ? { postingChanges: [], balanceChanges: [] } : await loadAdvanceVatPlan(original, tx);
    const after = await loadAdvanceVatPlan(original, tx, undefined, undefined, neu);
    const gewichte = eigener && erloese && erloese.size > 0 ? erloese : await rechnungKost1Gewichte(tx, original.id);
    postings.push(...((await steuerUmbuchungen(tx, original.id, before, after, gewichte))?.postings ?? []));
  }
  return postings;
}
