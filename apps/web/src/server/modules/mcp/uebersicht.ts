import { z } from "zod";
import { openPositions } from "../auswertungen/index.ts";
import { listFristen } from "../finanzamt/index.ts";
import { limitSchema, offsetSchema, seite } from "./seite.ts";
import { ladeStand } from "./stand.ts";
import { euro, link, type McpTool, tool } from "./werkzeug.ts";

/*
 * Werkzeuge für den Stand auf einen Blick: uebersicht, fristen und offene_posten.
 */

export const UEBERSICHT_TOOLS: McpTool[] = [
  tool({
    name: "uebersicht",
    title: "Übersicht",
    description:
      "Stand auf einen Blick: aktuelle Umsatzsteuer-Voranmeldung mit Zahllast und Fälligkeit, offene und überfällige Rechnungen, " +
      "Umsatz netto im Monat und im Vormonat (Erlöskonten nach Buchungsdatum), Belege zu prüfen, Bankumsätze ohne Zuordnung, ausstehende AfA, Einspruchsfristen, ELSTER-Zertifikat und die " +
      "nächsten offenen Fristen ohne Kündigungstage. Guter Einstieg vor jeder anderen Frage.",
    scope: "haben:lesen",
    input: {},
    run: async (_args, { today }) => {
      const s = await ladeStand(today);
      return {
        heute: s.heute,
        firma: s.firma,
        firmendatenUnvollstaendig: s.firmendatenUnvollstaendig,
        voranmeldung: s.voranmeldung
          ? {
              zeitraum: s.zeitraum,
              bezeichnung: s.voranmeldung.bezeichnung,
              faellig: s.voranmeldung.faellig,
              status: s.voranmeldung.status,
              zahllast: euro(s.voranmeldung.zahllast),
              link: link(s.voranmeldung.pfad),
            }
          : { zeitraum: s.zeitraum, hinweis: "Kleinunternehmer: keine Voranmeldung" },
        rechnungen: {
          offenSumme: euro(s.rechnungen.offenSumme),
          offenAnzahl: s.rechnungen.offenAnzahl,
          ueberfaelligAnzahl: s.rechnungen.ueberfaelligAnzahl,
          entwuerfe: s.rechnungen.entwuerfe,
          umsatzNettoMonat: { monat: s.rechnungen.umsatzNettoMonat.monat, betrag: euro(s.rechnungen.umsatzNettoMonat.betrag) },
          umsatzNettoVormonat: { monat: s.rechnungen.umsatzNettoVormonat.monat, betrag: euro(s.rechnungen.umsatzNettoVormonat.betrag) },
        },
        belegeZuPruefen: s.belegeZuPruefen,
        bankumsaetzeOhneZuordnung: s.bankumsaetzeOhneZuordnung,
        afaNochNichtGebucht: s.afaNochNichtGebucht,
        einspruchsfristen: s.einspruchsfristen,
        elsterZertifikatGueltigBis: s.elsterZertifikatGueltigBis,
        naechsteFristen: s.naechsteFristen.map((f) => ({ datum: f.datum, titel: f.titel, link: link(f.pfad) })),
      };
    },
  }),

  tool({
    name: "fristen",
    title: "Fristen",
    description:
      "Fristen beim Finanzamt: Voranmeldungen, Jahreserklärungen, Vorauszahlungen, Einspruchsfristen aus Bescheiden und Ablauf des " +
      "ELSTER-Zertifikats. Mit art=zugang der Ablauf der Freigabe zum Kontoabruf bei Bank oder Zahlungsdienstleister. Dazu mit art=vertrag die letzten Kündigungstage laufender Verträge. Standard: nur offene Fristen; mit alle=true auch Erledigtes der letzten 60 Tage.",
    scope: "haben:lesen",
    input: { alle: z.boolean().default(false).describe("Auch erledigte Fristen zeigen") },
    run: async ({ alle }, { today }) =>
      (await listFristen(today))
        .filter((f) => alle || f.status !== "erledigt")
        .map((f) => ({
          datum: f.datum,
          art: f.art,
          titel: f.titel,
          detail: f.detail,
          status: f.status,
          ueberfaellig: f.status === "offen" && f.datum < today,
          link: link(f.link),
        })),
  }),

  tool({
    name: "offene_posten",
    title: "Offene Posten",
    description:
      "Offene Forderungen (festgeschriebene Rechnungen, die noch nicht bezahlt sind) und offene Verbindlichkeiten (gebuchte Belege, " +
      "die per Bank zu zahlen sind), nach Fälligkeit, mit Summen und Tagen über Fälligkeit. Eine Rechnung mit Ratenzahlung steht " +
      "mit jeder offenen Rate einzeln darin, zum Termin der Rate.",
    scope: "haben:lesen",
    input: { limit: limitSchema, offset: offsetSchema },
    run: async ({ limit, offset }, { today }) => {
      const open = await openPositions(today);
      const map = (items: typeof open.receivables) =>
        seite(items, limit, offset).eintraege.map((i) => ({
          nummer: i.number,
          partner: i.party,
          datum: i.date,
          faellig: i.dueDate,
          brutto: euro(i.gross),
          offen: euro(i.open),
          tageUeberfaellig: Math.max(0, i.daysOverdue),
          ...(i.rate && { rate: `${i.rate.nr} von ${i.rate.von}` }),
        }));
      return {
        limit,
        offset,
        forderungen: {
          summe: euro(open.receivablesTotal),
          davonUeberfaellig: euro(open.receivablesOverdue),
          anzahl: open.receivables.length,
          total: open.receivables.length,
          posten: map(open.receivables),
        },
        verbindlichkeiten: {
          summe: euro(open.payablesTotal),
          davonUeberfaellig: euro(open.payablesOverdue),
          anzahl: open.payables.length,
          total: open.payables.length,
          posten: map(open.payables),
        },
        link: link("/auswertungen"),
      };
    },
  }),
];
