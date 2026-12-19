import type { RefObject } from "react";
import type { Fehler } from "./DauerbelegTeile.tsx";
import { Field } from "./Field.tsx";
import { FilePicker } from "./FilePicker.tsx";
import { Select } from "./Select.tsx";
import { NewTabLink } from "./NewTabLink.tsx";

/* Das Dokument des Dauerbelegs in der Karte „Vorlagedaten“ (DauerbelegTeile.tsx): was es zur Umsatzsteuer sagt und die Datei */

/**
 * Was das Dokument zur Umsatzsteuer sagt: Steuer gesondert ausgewiesen (§ 14 Abs. 4 Nr. 8 UStG), nur Endbetrag und Steuersatz
 * bis 250 € je Termin (Kleinbetragsrechnung, § 33 UStDV, #1101) oder keine Steuer
 */
export type SteuerNachweis = "ausweis" | "kleinbetrag" | "keine";

/** Die Wahl kurz, was sie heißt als zweite Zeile darunter (Select, `description`) */
const NACHWEISE: { value: SteuerNachweis; label: string; description: string }[] = [
  { value: "ausweis", label: "Gesondert ausgewiesen", description: "Dauerrechnung oder Vertrag mit Steuerbetrag" },
  { value: "kleinbetrag", label: "Kleinbetragsrechnung", description: "Nur Endbetrag und Steuersatz, höchstens 250 € je Termin" },
  { value: "keine", label: "Nicht ausgewiesen", description: "Etwa Wohnraum- und viele Gewerbemieten (§ 4 Nr. 12 UStG) oder Versicherungen" },
];

const VORSTEUER_DOCS = "https://haben.app/belege.html#vorsteuer-nur-mit-steuerausweis-oder-als-kleinbetragsrechnung";
/** Folge zuerst, die Regel dahinter in der Doku (DESIGN.md, Beleg-Editoren: ein Hinweis ist eine Zeile) */
const KEINE_VORSTEUER = (
  <>
    Ohne Steuerausweis ziehst du keine Vorsteuer ab, die Beträge stehen mit 0 %. <NewTabLink href={VORSTEUER_DOCS}>Wann Vorsteuer geht</NewTabLink>
  </>
);

export function SteuerNachweisFeld({
  nachweis,
  chooseNachweis,
  kleinunternehmer,
}: {
  nachweis: SteuerNachweis;
  chooseNachweis: (nachweis: SteuerNachweis) => void;
  kleinunternehmer: boolean;
}) {
  const hinweis = kleinunternehmer
    ? "Als Kleinunternehmer ziehst du keine Vorsteuer ab; Haben bucht den Bruttobetrag als Aufwand."
    : nachweis === "keine"
      ? KEINE_VORSTEUER
      : undefined;
  return (
    <Field label="Umsatzsteuer im Dokument" className="ek-halb" hint={hinweis}>
      {(control) => (
        <Select {...control} name="steuerNachweis" value={nachweis} options={NACHWEISE} onChange={(wahl) => chooseNachweis(wahl as SteuerNachweis)} />
      )}
    </Field>
  );
}

/**
 * Die Datei der Vorlage. Ist schon eine hinterlegt, nennt das Feld sie mit Link (#355): Sonst läse sich „Keine Datei
 * gewählt“ wie ein fehlender Vertrag, und man ersetzte ihn, ohne den alten zu sehen. Eine eigene Karte daneben braucht
 * es dafür nicht mehr
 */
export function VertragFeld(props: {
  error: Fehler;
  isNew: boolean;
  withoutFile: boolean;
  aktuell: { href: string; name: string; groesse: string } | null;
  /** Die Datei eines Belegs (#3298): steht fest und wird nicht hochgeladen */
  datei?: { href: string; name: string; groesse: string } | null;
  fileRef: RefObject<HTMLInputElement | null>;
  setHasFile: (has: boolean) => void;
}) {
  const { error, isNew, withoutFile, aktuell, datei = null, fileRef, setHasFile } = props;
  return (
    <Field
      label={
        isNew ? "Vertrag oder Dauerrechnung" : withoutFile ? "Vertrag oder Dauerrechnung (vor dem Fortsetzen nötig)" : "Neuer Vertrag oder Nachtrag (optional)"
      }
      className="ek-halb"
      hint={
        datei ? (
          <>
            Aus dem Beleg: <NewTabLink href={datei.href}>{datei.name}</NewTabLink> ({datei.groesse}). Die Vorlage hängt an derselben Datei, der Beleg gilt
            danach als „In Vorlage übernommen“.
          </>
        ) : aktuell && !isNew ? (
          <>
            Hinterlegt: <NewTabLink href={aktuell.href}>{aktuell.name}</NewTabLink> ({aktuell.groesse}). Ein neuer gilt für künftige Belege, die angelegten
            behalten ihre Datei.
          </>
        ) : withoutFile ? (
          "Noch keine Datei: Lade den Vertrag oder die Dauerrechnung hoch, bevor du fortsetzt."
        ) : (
          "Ersetzt bei der Miete die monatliche Rechnung (GoBD: keine Buchung ohne Beleg)."
        )
      }
      error={error("file")}
    >
      {(control) =>
        datei ? (
          <p style={{ margin: 0 }}>{datei.name}</p>
        ) : (
          <FilePicker
            {...control}
            inputRef={fileRef}
            accept="application/pdf,image/jpeg,image/png,image/webp,image/heic,.xml"
            required={isNew}
            onChange={(e) => setHasFile((e.target.files?.length ?? 0) > 0)}
          />
        )
      }
    </Field>
  );
}
