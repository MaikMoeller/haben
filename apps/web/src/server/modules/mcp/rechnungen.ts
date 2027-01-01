import { naechsteRate } from "@haben/core";
import { z } from "zod";
import { listInvoices, overdueInvoices, type RatenStand } from "../rechnungen/index.ts";
import { limitSchema, offsetSchema, seite } from "./seite.ts";
import { euro, link, type McpTool, tool, yearSchema } from "./werkzeug.ts";

/*
 * Werkzeuge zu Ausgangsrechnungen: ueberfaellige_rechnungen und rechnungen.
 */

/** „2 von 6“ für die nächste offene Rate, dazu die Fälligkeit auf der Rechnung; ohne Ratenzahlung nichts */
function ratenzahlung(raten: RatenStand | null) {
  if (!raten) return {};
  const naechste = naechsteRate(raten.stand);
  return {
    ratenzahlung: {
      vereinbartAm: raten.agreedOn,
      naechsteRate: naechste ? `${naechste.nr} von ${raten.stand.length}` : null,
      naechsteRateOffen: euro(naechste?.open ?? 0),
      faelligLautRechnung: raten.faelligLautRechnung,
    },
  };
}

export const RECHNUNGEN_TOOLS: McpTool[] = [
  tool({
    name: "ueberfaellige_rechnungen",
    title: "Überfällige Rechnungen",
    description:
      "Überfällige Ausgangsrechnungen mit offenem Betrag, letzter Mahnstufe, ob die Frist der letzten Mahnung noch läuft und " +
      "bis wann die Rechnung vom Mahnen ausgenommen ist. davonUeberfaellig ist bei einer Ratenzahlung nur, was an Raten fehlt.",
    scope: "haben:lesen",
    input: {},
    run: async (_args, { today }) =>
      (await overdueInvoices(today)).map((i) => ({
        nummer: i.number,
        kunde: i.customer,
        datum: i.issueDate,
        faellig: i.dueDate,
        offen: euro(i.open),
        davonUeberfaellig: euro(i.faellig.betrag),
        letzteMahnstufe: i.lastDunning?.level ?? 0,
        mahnfristLaeuft: i.waiting,
        nichtMahnenBis: i.hold?.until ?? null,
        naechsteStufe: i.abgetreten || i.hold ? null : i.nextLevel,
        link: link(i.abgetreten || i.hold ? `/rechnungen/${i.id}` : `/rechnungen/mahnwesen/${i.id}`),
      })),
  }),

  tool({
    name: "rechnungen",
    title: "Rechnungen",
    description:
      "Ausgangsrechnungen, neueste zuerst, wahlweise gefiltert nach Status (entwurf, offen, teilbezahlt, bezahlt, ueberfaellig, " +
      "storniert, storno, korrektur), Jahr oder Suchbegriff im Kundennamen bzw. in der Nummer. Bei einer Ratenzahlung ist faellig " +
      "der Termin der nächsten offenen Rate.",
    scope: "haben:lesen",
    input: {
      status: z.enum(["entwurf", "offen", "teilbezahlt", "bezahlt", "ueberfaellig", "storniert", "aufgehoben", "storno", "korrektur"]).optional(),
      jahr: yearSchema.optional().describe("Rechnungsjahr"),
      suche: z.string().max(100).optional().describe("Teil des Kundennamens oder der Rechnungsnummer"),
      limit: limitSchema,
      offset: offsetSchema,
    },
    run: async ({ status, jahr, suche, limit, offset }, { today }) => {
      const term = suche?.trim().toLowerCase();
      const rows = (await listInvoices(today))
        .filter((i) => !status || i.listStatus === status)
        .filter((i) => !jahr || i.issueDate.startsWith(String(jahr)))
        .filter((i) => !term || i.customer.toLowerCase().includes(term) || (i.number ?? "").toLowerCase().includes(term));
      const { eintraege, ...blatt } = seite(rows, limit, offset);
      return {
        anzahl: rows.length,
        ...blatt,
        rechnungen: eintraege.map((i) => ({
          nummer: i.number,
          art: i.kind,
          status: i.listStatus,
          kunde: i.customer,
          datum: i.issueDate,
          faellig: i.dueDate,
          ...ratenzahlung(i.raten),
          netto: euro(i.net),
          brutto: euro(i.gross),
          offen: euro(i.open),
          link: link(`/rechnungen/${i.id}`),
        })),
      };
    },
  }),
];
