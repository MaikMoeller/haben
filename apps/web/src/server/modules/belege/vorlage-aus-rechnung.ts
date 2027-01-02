import { randomUUID } from "node:crypto";
import { type Cents, folgezeitraum, type Prozent, terminAbStichtag } from "@haben/core";
import { z } from "zod";
import { type DauerbelegAnfang, type DauerbelegValues, naechsterMonatserster } from "../../../lib/dauerbeleg-werte.ts";
import { LEERE_LAUFZEIT } from "../../../lib/vertragslaufzeit.ts";
import { einzigeVertragsnummer } from "./beleg-einordnung.ts";
import { type Belegposition, istEntnahme, loadPositionen, positionenAusBeleg } from "./positionen.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { bruttoPosition, erlaubt, istSatz, jeSatzUndKonto, lieferantenKontakt, mitNutzbarenKonten } from "./vorlage-aus-umsatz.ts";

/*
 * „Als Dauerbeleg anlegen“ an einer gewöhnlichen Rechnung (#4479): füllt das Formular aus den gespeicherten Angaben des Belegs,
 * nicht aus der Auslesung. So zählen Korrekturen von Hand, und es geht auch mit einer E-Rechnung.
 */

interface Rechnung {
  id: string;
  supplierName: string;
  supplierUstId: string;
  supplierContactId: string | null;
  payment: DauerbelegValues["payment"];
  currency: string;
  net: Cents;
  tax: Cents;
  category: string | null;
  ownAccountId: string | null;
  privateShare: Prozent;
  serviceFrom: string | null;
  serviceTo: string | null;
  extraction: Record<string, unknown> | null;
}

type Position = DauerbelegValues["amounts"][number];
type Zeile = Pick<Belegposition, "taxRate" | "net" | "tax" | "category" | "ownAccountId" | "description" | "parentId" | "allocation">;
/** `platz`: Stelle im Beleg ab 1, auf die ein Privatanteil mit `parentId` verweist */
type Vorlagenzeile = Omit<Zeile, "taxRate" | "category"> & { taxRate: Position["taxRate"]; category: string; platz: number };
type Gruppe = Vorlagenzeile & { gleiche: Vorlagenzeile[] };

const VERTRAGSNUMMER_MAX = 100;
const vertragsnummern = z.union([z.string(), z.array(z.string())]);

const STEUER_FEHLT =
  "Die Umsatzsteuer der Rechnung ist nicht übernommen: Ein Dauerbeleg kennt nur Beträge in Euro ab 0 € zu 19, 7 oder 0 %. Deshalb steht hier der Bruttobetrag ohne Umsatzsteuer.";

const STEUER_PRUEFEN =
  "Prüfe die Vorsteuer: Zu den späteren Terminen ziehst du sie nur ab, wenn dieses Dokument auch für sie als Rechnung gilt, etwa eine Dauerrechnung. Schickt der Lieferant jedes Mal eine neue Rechnung, wähle „Nicht ausgewiesen“ und trag den Bruttobetrag ein.";

const position = ({ taxRate, net, tax, category, ownAccountId, gleiche }: Gruppe): Position => ({
  taxRate,
  net,
  tax,
  category,
  ownAccountId,
  description: [...new Set(gleiche.map((z) => z.description.trim()).filter((text) => text !== ""))].join(", ").slice(0, 200),
});

/** Eine Position mit den Privatanteilen ihrer Zeilen; die Fläche bleibt nur, wenn sie zu genau einer Zeile gehört */
function mitPrivatanteil(gruppe: Gruppe, entnahmen: readonly Vorlagenzeile[]): Position[] {
  const [anteil] = jeSatzUndKonto(entnahmen.filter((e) => gruppe.gleiche.some((z) => z.platz === e.parentId)));
  if (!anteil) return [position(gruppe)];
  const key = randomUUID();
  const flaeche = gruppe.gleiche.length === 1 && gruppe.category !== "" && anteil.allocation ? { allocation: anteil.allocation } : {};
  return [
    { ...position(gruppe), key },
    { ...position(anteil), parentKey: key, ...flaeche },
  ];
}

/**
 * Beträge je Satz und Kategorie. Trägt ein Dauerbeleg eine Zeile nicht (anderer Satz, Abzug, Fremdwährung), steht der
 * Bruttobetrag ohne Umsatzsteuer da: Nur die übrigen Zeilen sähen vollständig aus. Eine Kategorie, die ein Dauerbeleg nicht
 * kennt, bleibt zu wählen; ein Privatanteil bleibt Entnahme.
 */
export function positionenDerRechnung(zeilen: readonly Zeile[], brutto: Cents, inEuro: boolean): Position[] {
  const uebernehmbar = zeilen.flatMap((zeile, i): Vorlagenzeile[] => {
    const { taxRate, net, tax, category } = zeile;
    if (!istSatz(taxRate) || net < 0 || tax < 0) return [];
    if (istEntnahme(zeile)) return [{ ...zeile, taxRate, category: category!, platz: i + 1 }];
    return [{ ...zeile, taxRate, category: erlaubt(category) ? category : "", ownAccountId: erlaubt(category) ? zeile.ownAccountId : null, platz: i + 1 }];
  });
  const entnahmen = uebernehmbar.filter(istEntnahme);
  if (!inEuro || uebernehmbar.length !== zeilen.length || entnahmen.length === zeilen.length) return [bruttoPosition(brutto, zeilen)];
  return [
    ...jeSatzUndKonto(uebernehmbar.filter((z) => !istEntnahme(z))).flatMap((gruppe) => mitPrivatanteil(gruppe, entnahmen)),
    ...jeSatzUndKonto(entnahmen.filter((z) => z.parentId == null)).map(position),
  ];
}

/** Intervall und erster Termin nach dem Zeitraum; liegt der zurück, der erste ab heute, sonst entstünden Belege für vergangene Jahre */
function termine(rechnung: Rechnung, heute: string): Pick<DauerbelegAnfang, "recurrence" | "nextDate" | "anchorDay"> {
  const folge = folgezeitraum(rechnung.serviceFrom, rechnung.serviceTo);
  if (!folge) {
    const nextDate = naechsterMonatserster(heute);
    return { recurrence: "", nextDate, anchorDay: Number(nextDate.slice(8, 10)) };
  }
  const anchorDay = Number(rechnung.serviceFrom!.slice(8, 10));
  return { recurrence: folge.recurrence, nextDate: terminAbStichtag({ ...folge, anchorDay }, heute), anchorDay };
}

function vertragsnummer(extraction: Record<string, unknown> | null): string {
  const gelesen = vertragsnummern.safeParse(extraction?.vertragsnummer);
  const nummer = gelesen.success ? einzigeVertragsnummer(gelesen.data) : "";
  return nummer.length <= VERTRAGSNUMMER_MAX ? nummer : "";
}

export async function rechnungsWerte(rechnung: Rechnung, heute: string): Promise<{ hinweis: string | null; initial: DauerbelegAnfang }> {
  const gespeichert = await loadPositionen(rechnung.id);
  // Ein Altbeleg trägt seinen Privatanteil als Prozentsatz am Beleg statt als Entnahme
  const zeilen = rechnung.privateShare > 0 ? positionenAusBeleg({ ...rechnung, fremd: false }, gespeichert) : gespeichert;
  const amounts = await mitNutzbarenKonten(positionenDerRechnung(zeilen, rechnung.net + rechnung.tax, rechnung.currency === "EUR"));
  const kontakt = await lieferantenKontakt(rechnung.supplierContactId, null);
  const supplierName = rechnung.supplierName.trim() || (kontakt?.name ?? "");
  const taxShown = amounts.some((a) => a.tax !== 0);
  const { kleinunternehmer } = await loadCompany();
  return {
    // Kleinunternehmer ziehen keine Vorsteuer ab, das sagt ihnen das Formular
    hinweis: taxShown ? (kleinunternehmer ? null : STEUER_PRUEFEN) : rechnung.tax !== 0 ? STEUER_FEHLT : null,
    initial: {
      name: supplierName.slice(0, 200),
      supplierName,
      supplierUstId: rechnung.supplierUstId || (kontakt?.ustId ?? ""),
      supplierContactId: kontakt?.id ?? null,
      reference: vertragsnummer(rechnung.extraction),
      payment: rechnung.payment,
      amounts,
      taxShown,
      kleinbetrag: false,
      note: "",
      ...termine(rechnung, heute),
      // Wann der Vertrag begann, sagt eine Rechnung nicht
      startDate: null,
      endDate: null,
      dueDays: 0,
      laufzeit: LEERE_LAUFZEIT,
    },
  };
}
