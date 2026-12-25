import { eRechnungHinweis, type ERechnungStufe } from "@haben/core";
import { Icon } from "../../../components/Icon.tsx";
import { NewTabLink } from "../../../components/NewTabLink.tsx";
import { land } from "../../../lib/land.ts";
import type { Detail } from "./-beleg-vorschau.tsx";
import type { DocumentFormState } from "./-beleg-zustand.ts";

/*
 * Hinweis am Beleg, wenn der Lieferant eine E-Rechnung hätte schicken müssen (#4058). Er folgt dem Eingabestand des
 * Formulars und verschwindet, sobald Datum, Betrag oder Lieferant nicht mehr passen. Nur ein Hinweis, keine Sperre.
 */

const E_RECHNUNG_DOCS = "https://haben.app/belege.html#rechnungen-ohne-e-rechnung-ab-2027";

type Eingaben = Pick<
  DocumentFormState,
  | "locked"
  | "documentDate"
  | "serviceFrom"
  | "serviceTo"
  | "reverseCharge"
  | "parsed"
  | "foreign"
  | "euroGross"
  | "belegBetrag"
  | "abrechnung"
  | "supplierContactId"
  | "supplierUstId"
>;

/**
 * Die Stufe des Hinweises zum Eingabestand. Keiner an gebuchten und abgelegten Belegen und an solchen aus einem
 * Dauerbeleg: Deren Datei ist der Vertrag, und eine E-Rechnung reicht einmal (BMF-Schreiben vom 15.10.2024, Rn. 44 bis 46).
 * Keiner auch an der erkannten eigenen Ausgangsrechnung und der Gutschrift eines Kunden: Dort ist niemand der Lieferant.
 */
export function eRechnungStufeAmBeleg(
  f: Eingaben,
  data: Pick<Detail, "eRechnung" | "zustand" | "suppliers" | "belegLieferant" | "ausDauerbeleg" | "ausgang">,
  inland: string = land.inland,
): ERechnungStufe | null {
  if (inland !== "DE" || f.locked || data.ausgang || data.eRechnung || data.ausDauerbeleg || data.zustand === "abgelegt" || data.zustand === "in_vorlage")
    return null;
  // Maßgeblich ist der Gesamtbetrag der Rechnung (Rn. 23), bei einer Abrechnung über einen Zeitraum nicht die Differenz
  const betrag = f.abrechnung ? f.abrechnung.kostensumme : f.belegBetrag;
  const kontakt = [...data.suppliers, data.belegLieferant].find((s) => s?.id === f.supplierContactId);
  return eRechnungHinweis({
    belegdatum: f.documentDate,
    leistungVon: f.serviceFrom || null,
    leistungBis: f.serviceTo || null,
    brutto: f.foreign ? f.euroGross : betrag,
    // Bei § 13b und Erwerb rechnet Haben die Steuer selbst aus, ausgewiesen ist keine
    steuerAusgewiesen: !f.reverseCharge && f.parsed.some((p) => p.tax !== 0),
    lieferant: {
      land: kontakt?.land ?? null,
      plz: kontakt?.plz ?? "",
      vatTerritory: kontakt?.vatTerritory ?? null,
      ustId: f.supplierUstId.trim().toUpperCase(),
      eInvoiceExemption: kontakt?.eInvoiceExemption ?? null,
    },
  });
}

const WAS_TUN: Record<ERechnungStufe, string> = {
  umsatzgrenze:
    "2027 geht es noch ohne, wenn dein Lieferant 2026 höchstens 800.000\u00a0€ Umsatz hatte: Vermerke das am Kontakt unter „Weitere Angaben“. Sonst bitte ihn um eine E-Rechnung (XRechnung oder ZUGFeRD).",
  ausnahmen: "Bitte deinen Lieferanten um eine E-Rechnung (XRechnung oder ZUGFeRD).",
};

/**
 * Der Hinweis über dem Formular; ohne Stufe rendert die Komponente nichts. `vorsteuer`: Die Firma zieht Vorsteuer ab;
 * `nurLesen`: Die Steuerberatung kann nichts davon tun und bekommt nur die Feststellung
 */
export function ERechnungHinweis({ stufe, vorsteuer, nurLesen }: { stufe: ERechnungStufe | null; vorsteuer: boolean; nurLesen: boolean }) {
  if (!stufe) return null;
  return (
    <div className="banner" role="status">
      <Icon name="alert" />
      <span>
        Für diese Rechnung kann eine E-Rechnung nötig sein.{vorsteuer && " Fehlt sie, ist der Vorsteuerabzug unsicher."}
        {!nurLesen && ` ${WAS_TUN[stufe]} Buchen kannst du trotzdem.`}{" "}
        <NewTabLink href={E_RECHNUNG_DOCS} style={{ whiteSpace: "nowrap" }}>
          Mehr dazu
        </NewTabLink>
      </span>
    </div>
  );
}
