import { planwertePosten, roundHalfAwayFromZero, wirkung, type Cents, type LiquiditaetsPosten, type PlanDeckung, type PlanKostenart } from "@haben/core";
import { inArray } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { aufwandDerBelege, aufwandDerVorlage, gezahltJeKostenart, kategorieKostenart, plaeneImZeitraum, vertraegeLaden } from "../auswertungen/index.ts";
import { listDauerbelege } from "../belege/index.ts";
import type { Kontext } from "./kontext.ts";
import { steuerJeRechnung } from "./offene-posten.ts";

/*
 * Rest des Plans (#1611) in der Vorschau (#3933). `gedeckt` sagt je Kostenart und Monat, was vom Plan abgeht, immer ohne
 * abziehbare Steuer wie der Plan selbst:
 *   Rechnung, wiederkehrende Rechnung, Abschlag → Umsatzerlöse
 *   Beleg, Dauerbeleg                           → die Kostenarten ihrer Positionen
 *   Lohn, Lohnsteuer, Sozialversicherung        → Personalkosten
 *   Darlehen                                    → Zinsaufwand, nur der Zinsanteil; Tilgung ist kein Aufwand
 *   im laufenden Monat schon Gezahltes          → seine Kostenart nach Zufluss und Abfluss
 * Dazu gehört je Betrag sein Vertrag (Dauerbeleg, wiederkehrende Rechnung, Darlehen): Steht der im Plan, deckt der Betrag nur ihn.
 * Alte Belege mit einem Privatanteil in Prozent haben keinen Aufwand je Position und gehen nicht ab.
 * Umsatzsteuer, Voraus- und Nachzahlungen der Ertragsteuern plant niemand als Kostenart, die in die Vorschau geht. Planposten
 * von Hand (#2760) haben keine Kostenart; wer eine Ausgabe dort und im Plan einträgt, hat sie doppelt (docs/liquiditaet.md).
 */

type Anteil = Pick<PlanDeckung, "kostenart" | "betrag">;

/** Netto-Erlöse im Betrag einer Rechnung; der Posten trägt seine Steuer nur bei Ist */
async function erloeseJeRechnung(posten: readonly LiquiditaetsPosten[]): Promise<(p: LiquiditaetsPosten) => Anteil[]> {
  const steuern = await steuerJeRechnung(posten.flatMap((p) => (p.quelle.art === "rechnung" ? [p.quelle.id] : [])));
  return (p) => {
    const { tax, gross } = steuern.get(p.quelle.id) ?? { tax: 0, gross: 0 };
    return erloese(wirkung(p) - (gross === 0 ? 0 : roundHalfAwayFromZero((wirkung(p) * tax) / gross)));
  };
}

const erloese = (betrag: Cents): Anteil[] => [{ kostenart: "erloese", betrag }];

/** Aufwand der offenen Belege nach ihren Positionen, anteilig zum offenen Betrag */
async function aufwandJeBeleg(k: Kontext, posten: readonly LiquiditaetsPosten[]): Promise<(p: LiquiditaetsPosten) => Anteil[]> {
  const d = schema.documents;
  const ids = posten.flatMap((p) => (p.quelle.art === "beleg" ? [p.quelle.id] : []));
  const belege = ids.length === 0 ? [] : await db.select().from(d).where(inArray(d.id, ids));
  const brutto = new Map(belege.map((b) => [b.id, b.gross]));
  const aufwand = await aufwandDerBelege(
    belege.map((b) => ({ ...b, firma: { kleinunternehmer: k.kleinunternehmer(b.documentDate ?? k.heute), ohneVorsteuerabzug: k.ohneVorsteuerabzug } })),
    "euer",
    kategorieKostenart(k.kontenrahmen, "euer"),
  );
  return (p) => {
    const gross = brutto.get(p.quelle.id);
    if (!gross) return [];
    return mitKostenart(aufwand.get(p.quelle.id) ?? []).map((t) => ({ ...t, betrag: roundHalfAwayFromZero((t.betrag * -wirkung(p)) / gross) }));
  };
}

const mitKostenart = (teile: readonly { kostenart: PlanKostenart | null; betrag: Cents }[]): Anteil[] =>
  teile.flatMap(({ kostenart, betrag }) => (kostenart ? [{ kostenart, betrag }] : []));

/** Aufwand eines Dauerbelegs je Termin; die Vorsteuer hängt am Tag des Belegs */
async function aufwandJeDauerbeleg(k: Kontext): Promise<(p: LiquiditaetsPosten) => Anteil[]> {
  const vorlagen = new Map((await listDauerbelege()).map(({ vorlage }) => [vorlage.id, vorlage]));
  const kostenart = kategorieKostenart(k.kontenrahmen, "euer");
  return (p) => {
    const vorlage = vorlagen.get(p.quelle.id);
    const firma = { kleinunternehmer: k.kleinunternehmer(p.steuer?.datum ?? p.datum), ohneVorsteuerabzug: k.ohneVorsteuerabzug };
    return vorlage ? mitKostenart(aufwandDerVorlage(vorlage, firma, kostenart)) : [];
  };
}

/** Was vom Plan schon gedeckt ist: durch die Posten der übrigen Quellen und durch Zahlungen seit dem Ersten des laufenden Monats */
async function gedeckt(k: Kontext, posten: readonly LiquiditaetsPosten[]): Promise<PlanDeckung[]> {
  const vertragVon = await vertraegeLaden();
  const rechnung = await erloeseJeRechnung(posten);
  const beleg = await aufwandJeBeleg(k, posten);
  const dauerbeleg = await aufwandJeDauerbeleg(k);
  const anteile = (p: LiquiditaetsPosten): Anteil[] => {
    switch (p.quelle.art) {
      case "rechnung":
        return rechnung(p);
      case "wiederkehrend":
      case "abschlag":
        return erloese(wirkung(p) - (p.steuer?.betrag ?? 0));
      case "beleg":
        return beleg(p);
      case "dauerbeleg":
        return dauerbeleg(p);
      case "lohn":
      case "lohnsteuer":
      case "sozialversicherung":
        return [{ kostenart: "personal", betrag: -wirkung(p) }];
      default:
        return [];
    }
  };
  const vertragDesPostens = ({ quelle: { art, id } }: LiquiditaetsPosten) =>
    art === "dauerbeleg" || art === "wiederkehrend" ? id : vertragVon({ belegId: art === "beleg" ? id : null, rechnungId: art === "rechnung" ? id : null });
  const gezahlt = await gezahltJeKostenart({ von: `${k.heute.slice(0, 7)}-01`, bis: k.heute });
  return [
    ...gezahlt.map(({ quelle, ...g }) => ({ ...g, vertrag: vertragVon(quelle) })),
    ...posten.flatMap((p) => anteile(p).map((a) => ({ ...a, datum: p.datum, vertrag: vertragDesPostens(p) }))),
  ];
}

/**
 * Rest der gespeicherten Pläne im Horizont. `basis` lädt die Posten der übrigen Quellen, wie sie ohne die Schalter der Seite
 * stehen: Sonst füllte der Plan auf, was ein Schalter gerade weglässt. Ohne Plan wird nichts weiter gelesen.
 */
export async function planwerteLaden(
  k: Kontext,
  zinsen: readonly PlanDeckung[],
  basis: () => Promise<readonly LiquiditaetsPosten[]>,
): Promise<{ posten: LiquiditaetsPosten[]; hinweise: string[] }> {
  const plaene = await plaeneImZeitraum(`${k.heute.slice(0, 7)}-01`, k.bis);
  if (plaene.length === 0) return { posten: [], hinweise: [] };
  // Überfälliges fließt frühestens heute
  const ab = (p: PlanDeckung) => (p.datum < k.heute ? { ...p, datum: k.heute } : p);
  const summe = [...(await gedeckt(k, await basis())), ...zinsen].map(ab);
  const regeln = (datum: string) => ({ kleinunternehmer: k.kleinunternehmer(datum), ohneVorsteuerabzug: k.ohneVorsteuerabzug });
  return {
    posten: plaene.flatMap(({ jahr, zeilen, monate, zeitraumGeaendert }) =>
      zeitraumGeaendert ? [] : planwertePosten({ jahr, zeilen, monate, gedeckt: summe, heute: k.heute, bundesland: k.bundesland, regeln }),
    ),
    hinweise: plaene.flatMap(({ jahr, zeitraumGeaendert }) =>
      zeitraumGeaendert ? [`Der Plan ${jahr} fehlt in der Vorschau: Das Wirtschaftsjahr hat inzwischen andere Monate. Lege ihn unter Planung neu an.`] : [],
    ),
  };
}
