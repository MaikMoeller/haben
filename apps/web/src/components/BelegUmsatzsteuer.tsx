import type { SelfAssessedTax } from "@haben/core";
import { eingangSteuerKonten } from "../lib/konto-nummer.ts";
import { useKonten } from "../lib/use-konten.ts";
import { Field } from "./Field.tsx";
import { Select, type SelectOption } from "./Select.tsx";

/** Was die Wahl heißt, in Alltagssprache; Kennzahlen stehen eingeklappt darunter (Quelle: packages/core/src/posting.ts, REVERSE_CHARGE_IN und IG_ERWERB) */
const REVERSE_CHARGE_KURZ =
  "Die Rechnung weist keine deutsche Umsatzsteuer aus. Die Steuer schuldest du selbst, das heißt Reverse Charge nach § 13b UStG. Haben rechnet sie aus dem Netto und zieht sie, soweit abziehbar, als Vorsteuer wieder ab. Bezahlt wird nur der Nettobetrag.";

/** Der Normalfall; der Satz steht im Hinweis statt in der Option, damit sie am Handy nicht abgeschnitten wird */
const LIEFERANT_KURZ =
  "Mit oder ohne deutsche Umsatzsteuer auf der Rechnung, auch bei Kleinunternehmern und 0 %. Vorsteuer gibt es, soweit die Steuer ausgewiesen ist und du sie abziehen darfst.";

const ERKLAERUNG: Record<SelfAssessedTax, { kurz: string; details: string }> = {
  eu: {
    kurz: REVERSE_CHARGE_KURZ,
    details:
      "Voranmeldung: Netto in Kz 46, Steuer in Kz 47, Vorsteuer in Kz 67, im Monat der Leistung nach § 13b Abs. 1 UStG, mit dem Häkchen „Teilleistungen je Monat“ in jedem Monat ein gleicher Teil. Den Leistungszeitraum trägst du unter „Leistung“ ein. Nicht abziehbare Steuer wird Teil der Ausgabe.",
  },
  drittland: {
    kurz: REVERSE_CHARGE_KURZ,
    details:
      "Voranmeldung: Netto in Kz 84, Steuer in Kz 85, Vorsteuer in Kz 67, im Monat der Rechnung, spätestens im Monat nach der Leistung, nach § 13b Abs. 2 UStG. Den Leistungszeitraum trägst du unter „Leistung“ ein. Nicht abziehbare Steuer wird Teil der Ausgabe.",
  },
  bau: {
    kurz: "Ein Unternehmer aus Deutschland erbringt dir eine Bauleistung, und du erbringst selbst nachhaltig Bauleistungen, etwa mit der Bescheinigung USt 1 TG deines Finanzamts. Die Rechnung weist keine Umsatzsteuer aus und nennt die Steuerschuldnerschaft des Leistungsempfängers. Die Steuer schuldest du selbst. Haben rechnet sie aus dem Netto und zieht sie, soweit abziehbar, als Vorsteuer wieder ab. Bezahlt wird nur der Nettobetrag.",
    details:
      "Voranmeldung: Netto in Kz 84, Steuer in Kz 85, Vorsteuer in Kz 67, im Monat der Rechnung, spätestens im Monat nach der Leistung, nach § 13b Abs. 2 Nr. 4 und Abs. 5 Satz 2 UStG. Den Leistungszeitraum trägst du unter „Leistung“ ein. Bei einer Anzahlung entsteht die Steuer schon mit der Zahlung (§ 13b Abs. 4 Satz 2 UStG). Haben bucht sie dann zum Belegdatum. Nicht abziehbare Steuer wird Teil der Ausgabe.",
  },
  ig_erwerb: {
    kurz: "Ein Unternehmer aus einem anderen EU-Land liefert dir Ware ohne Umsatzsteuer, mit seiner und deiner USt-IdNr. auf der Rechnung. Die Erwerbsteuer schuldest du selbst. Haben rechnet sie aus dem Netto und zieht sie, soweit abziehbar, als Vorsteuer wieder ab. Bezahlt wird nur der Nettobetrag. Weist der Händler deutsche Umsatzsteuer aus, bleibt es ein gewöhnlicher Beleg.",
    details:
      "Voranmeldung: Netto in Kz 89 (19 %) bzw. Kz 93 (7 %), Vorsteuer in Kz 61, im Monat der Rechnung, spätestens im Monat nach der Lieferung, nach § 13 Abs. 1 Nr. 6 UStG. Das gilt auch bei Ist-Versteuerung. Das Lieferdatum trägst du unter „Leistung“ ein. Nicht abziehbare Steuer wird Teil der Ausgabe.",
  },
};

/** Der Erwerb als Kleinunternehmer (#4171): Steuer schulden ohne Abzug (§ 1a, § 15 Abs. 2, § 19 Abs. 1 UStG) */
const ERWERB_KLEINUNTERNEHMER = {
  schwelle:
    "Die Erwerbsteuer zahlst du mit einer Voranmeldung ans Finanzamt und bekommst sie als Kleinunternehmer nicht zurück. Sie fällt an, wenn du dem Händler deine USt-IdNr. genannt hast oder deine Wareneinkäufe aus der EU im Vorjahr über 12.500\u00a0€ netto lagen oder dieses Jahr voraussichtlich darüber liegen, bei Alkohol, Tabak und Mineralöl immer (§\u00a01a Abs. 3 bis 5 UStG).",
  kurz: "Haben rechnet die Erwerbsteuer aus dem Netto und bucht sie zu den Kosten der Ware. Der Händler bekommt nur den Nettobetrag. Hast du deine USt-IdNr. einmal genannt, gilt das mindestens zwei Kalenderjahre für alle Wareneinkäufe aus der EU. Weist der Händler Umsatzsteuer aus oder ist er selbst Kleinunternehmer, wähle „Vom Lieferanten ausgewiesen“.",
  details:
    "Voranmeldung: Netto in Kz 89 (19\u00a0%) bzw. Kz 93 (7\u00a0%), keine Vorsteuer in Kz 61, im Monat der Rechnung, spätestens im Monat nach der Lieferung, nach § 13 Abs. 1 Nr. 6 UStG. Das Lieferdatum trägst du unter „Leistung“ ein.",
};

/** Die Wahl in der Liste, kurz; was sie heißt, steht darunter als Satz (Select, `description`) */
export const UMSATZSTEUER_OPTIONEN: SelectOption[] = [
  { value: "", label: "Vom Lieferanten ausgewiesen", description: LIEFERANT_KURZ },
  { value: "eu", label: "§ 13b, EU-Leistung", description: "Reverse Charge: Die Steuer schuldest du selbst, bezahlt wird netto." },
  { value: "drittland", label: "§ 13b, Drittland-Leistung", description: "Reverse Charge: Die Steuer schuldest du selbst, bezahlt wird netto." },
  {
    value: "bau",
    label: "§ 13b, Bauleistung im Inland",
    description: "Bauleistung an dich als Bauleister: Die Steuer schuldest du selbst, bezahlt wird netto.",
  },
  { value: "ig_erwerb", label: "§ 1a, Erwerb aus der EU", description: "Ware aus einem anderen EU-Land: Die Erwerbsteuer schuldest du selbst." },
];

/**
 * Die Umsatzsteuer am Beleg (#1975): wer sie schuldet, als Auswahl in den Belegdaten. Leer heißt: der Lieferant, also ein
 * normaler Beleg mit oder ohne deutsche Umsatzsteuer (auch Kleinunternehmer, 0 %); die vier anderen Werte schuldest du
 * selbst. Was die Wahl heißt, steht in der Liste und eingeklappt darunter, mit den Kennzahlen der Voranmeldung (#1253).
 */
export function BelegUmsatzsteuer({
  value,
  onChange,
  looksLikeReverseCharge,
  kleinunternehmer,
  ohneVorsteuerabzug,
}: {
  value: SelfAssessedTax | null;
  onChange: (value: SelfAssessedTax | null) => void;
  /** Lieferant mit USt-IdNr. aus einem anderen EU-Land und keine Steuer auf dem Beleg */
  looksLikeReverseCharge: boolean;
  kleinunternehmer: boolean;
  /** Nur steuerfreie Umsätze: Die geschuldete Steuer wird Teil der Ausgabe, ein Vorsteuerkonto gibt es dann nicht */
  ohneVorsteuerabzug: boolean;
}) {
  const konten = useKonten();
  const optionen = UMSATZSTEUER_OPTIONEN.map((o) => {
    const steuerkonten =
      konten && eingangSteuerKonten(konten.kontenrahmen, (o.value || null) as SelfAssessedTax | null, kleinunternehmer || ohneVorsteuerabzug);
    return steuerkonten ? { ...o, description: `${o.description} ${steuerkonten}${kleinunternehmer || ohneVorsteuerabzug ? "" : ", soweit abziehbar"}.` } : o;
  });
  const erwerbKleinunternehmer = kleinunternehmer && value === "ig_erwerb";
  const erklaerung = erwerbKleinunternehmer ? ERWERB_KLEINUNTERNEHMER : value && ERKLAERUNG[value];
  return (
    <div className="beleg-umsatzsteuer">
      <Field
        label="Umsatzsteuer"
        hint={
          looksLikeReverseCharge && !value
            ? "Lieferant aus dem EU-Ausland ohne Umsatzsteuer auf der Rechnung? Bei einer Dienstleistung, etwa von Google, Microsoft oder AWS, ist es meist Reverse Charge (§ 13b), bei Ware ein innergemeinschaftlicher Erwerb (§ 1a)."
            : erwerbKleinunternehmer
              ? ERWERB_KLEINUNTERNEHMER.schwelle
              : undefined
        }
        announceHint
      >
        {(control) => <Select {...control} value={value ?? ""} options={optionen} onChange={(next) => onChange((next || null) as SelfAssessedTax | null)} />}
      </Field>
      {erklaerung && (
        <details>
          <summary className="small">Details zur Voranmeldung</summary>
          <p className="small" style={{ margin: "8px 0 0" }}>
            {erklaerung.kurz} {erklaerung.details}
          </p>
        </details>
      )}
    </div>
  );
}
