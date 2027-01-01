import { fristUeberfaellig, tageBis } from "@haben/core";
import { Fragment, type ReactNode, useId, useState } from "react";
import { Accordion } from "../../components/Accordion.tsx";
import { EinklappAbschnitt } from "../../components/firma/EinklappAbschnitt.tsx";
import { Erklaerung } from "../../components/Erklaerung.tsx";
import { FristStatus } from "../../components/FristStatus.tsx";
import { Icon } from "../../components/Icon.tsx";
import { Badge } from "../../components/Status.tsx";
import { shownAtFirst } from "../../components/TrimmedList.tsx";
import { formatDate } from "../../lib/format.ts";
import { fristenSerien, type Serie } from "../../lib/fristen-serien.ts";
import type { getFristen } from "../../server/functions/fristen.ts";

type Frist = Awaited<ReturnType<typeof getFristen>>["fristen"][number];

/** Je Art der Name in der Spalte, der Klartext auf Abruf und, wo es eindeutig ist, was zu tun ist */
const ART: Record<Frist["art"], { name: string; klartext: string; aktionen?: readonly string[] }> = {
  ustva: { name: "Umsatzsteuer", klartext: "Umsatzsteuer melden und zahlen", aktionen: ["Abgabe", "Zahlung"] },
  zm: { name: "Zusammenfassende Meldung", klartext: "Leistungen und Lieferungen an Firmen im EU-Ausland melden", aktionen: ["Abgabe"] },
  kapest: { name: "Kapitalertragsteuer", klartext: "Steuer auf Gewinnausschüttungen anmelden und zahlen", aktionen: ["Abgabe", "Zahlung"] },
  lsta: { name: "Lohnsteuer", klartext: "Lohnsteuer deiner Mitarbeiter anmelden und zahlen", aktionen: ["Abgabe", "Zahlung"] },
  lstb: { name: "Lohnsteuerbescheinigung", klartext: "Jahresbescheinigung über den Lohn je Mitarbeiter", aktionen: ["Abgabe"] },
  hinterlegung: { name: "Jahresabschluss", klartext: "Jahresabschluss hinterlegen oder offenlegen", aktionen: ["Abgabe"] },
  erklaerung: { name: "Erklärung", klartext: "Steuererklärung für das ganze Jahr", aktionen: ["Abgabe"] },
  vorauszahlung: { name: "Vorauszahlung", klartext: "Steuer für das laufende Jahr im Voraus zahlen", aktionen: ["Zahlung"] },
  einspruch: { name: "Einspruch", klartext: "Einspruch gegen einen Bescheid einlegen" },
  zertifikat: { name: "Zertifikat", klartext: "Zertifikat für das Senden an ELSTER erneuern" },
  zugang: { name: "Kontoabruf", klartext: "Freigabe zum Abruf bei der Bank oder beim Zahlungsdienstleister erneuern" },
  vertrag: { name: "Vertrag", klartext: "Letzter Tag, an dem sich ein Vertrag kündigen lässt" },
  sv: { name: "Sozialversicherung", klartext: "Beiträge und Meldungen für Mitarbeiter an die Sozialversicherung", aktionen: ["Abgabe"] },
};

const VORANMELDUNG = /^Umsatzsteuer-Voranmeldung\b/;

/** „UStVA Januar 2027“, damit der Titel in eine Zeile passt; die Abkürzung erklärt das Fragezeichen im Seitenkopf */
const titelKurz = (titel: string) => titel.replace(VORANMELDUNG, "UStVA");

/** Spalten einer Zeile; eine Serie zeigt darin Datum, Art und Stand ihres ersten Termins */
function Zeile({ frist, today, inSerie, children }: { frist: Frist; today: string; inSerie?: boolean; children: ReactNode }) {
  const { name, aktionen } = ART[frist.art];
  return (
    <tr className={inSerie ? "fristen-zeile in-serie" : "fristen-zeile"}>
      <td data-label="Datum">{formatDate(frist.datum)}</td>
      <td data-label="Frist">{children}</td>
      <td data-label="Art" className="small muted">
        {name}
      </td>
      <td data-label="Aktion">
        {aktionen && frist.status !== "erledigt" && (
          <span className="fristen-aktionen">
            {/* Mit Leerzeichen, sonst liest der Screenreader „AbgabeZahlung“ */}
            {aktionen.map((a, i) => (
              <Fragment key={a}>
                {i > 0 && " "}
                <Badge>{a}</Badge>
              </Fragment>
            ))}
          </span>
        )}
      </td>
      <td data-label="Status">
        <FristStatus frist={frist} today={today} />
      </td>
    </tr>
  );
}

function FristZeile({ frist, today, inSerie }: { frist: Frist; today: string; inSerie?: boolean }) {
  const titel = titelKurz(frist.titel);
  return (
    <Zeile frist={frist} today={today} inSerie={inSerie}>
      <span className="fristen-titel">
        <a href={frist.link}>{titel}</a>
        {/* Die Voranmeldung kehrt ständig wieder und ist im Seitenkopf erklärt; Kleinunternehmer brauchen den Grund */}
        {(frist.grund || !VORANMELDUNG.test(frist.titel)) && (
          <Erklaerung name={`Erklärung zu ${titel}`}>
            {ART[frist.art].klartext}
            {frist.detail && `: ${frist.grund ?? frist.detail}`}
          </Erklaerung>
        )}
      </span>
    </Zeile>
  );
}

function SerienZeilen({ serie, today }: { serie: Serie<Frist>; today: string }) {
  const [offen, setOffen] = useState(false);
  return (
    <>
      <Zeile frist={serie.fristen[0]!} today={today}>
        <button type="button" className="fristen-serie" aria-expanded={offen} onClick={() => setOffen(!offen)}>
          <span>{titelKurz(serie.titel)}</span>
          <Badge>
            <Icon name="repeat" size={12} /> {serie.fristen.length}
            <span className="visually-hidden"> Termine</span>
          </Badge>
        </button>
      </Zeile>
      {offen && serie.fristen.map((f) => <FristZeile key={f.id} frist={f} today={today} inSerie />)}
    </>
  );
}

/**
 * Ein Abschnitt der Tabelle; mit `kurz` kürzt er lange wie `TrimmedList`, das keine Tabellen kann (DESIGN.md › Aufklappen).
 * Nur „Später“ kürzt: Was überfällig oder bald fällig ist, steht ohne Klick da
 */
function Abschnitt({
  titel,
  fristen,
  today,
  leer,
  dringend,
  kurz,
}: {
  titel: string;
  fristen: Frist[];
  today: string;
  leer?: string;
  dringend?: boolean;
  kurz?: boolean;
}) {
  const [alle, setAlle] = useState(false);
  const id = useId();
  if (fristen.length === 0 && !leer) return null;
  // Überfälliges steht einzeln: Jeder liegen gelassene Termin soll ohne Klick zu sehen sein
  const zeilen = (dringend ? fristen : fristenSerien(fristen)).map((z: Frist | Serie<Frist>) =>
    "fristen" in z ? <SerienZeilen key={z.titel} serie={z} today={today} /> : <FristZeile key={z.id} frist={z} today={today} />,
  );
  const vorn = kurz ? shownAtFirst(zeilen.length) : zeilen.length;
  return (
    <tbody aria-labelledby={id} className={dringend ? "ist-dringend" : undefined}>
      <tr className="fristen-abschnitt">
        <th id={id} colSpan={5} scope="rowgroup">
          {titel} <span className="fristen-anzahl">{fristen.length}</span>
        </th>
      </tr>
      {fristen.length === 0 && (
        <tr>
          <td colSpan={5} className="small muted">
            {leer}
          </td>
        </tr>
      )}
      {zeilen.slice(0, vorn)}
      {zeilen.length > vorn && (
        <tr className="fristen-mehr">
          <td colSpan={5}>
            <button type="button" className="trimmed-more" aria-expanded={alle} onClick={() => setAlle(!alle)}>
              {zeilen.length - vorn} weitere
            </button>
          </td>
        </tr>
      )}
      {alle && zeilen.slice(vorn)}
    </tbody>
  );
}

/** Alle offenen Fristen in einer Tabelle, nach Dringlichkeit in Abschnitten */
export function OffeneFristen({ fristen, today }: { fristen: Frist[]; today: string }) {
  const bald = (f: Frist) => tageBis(f.datum, today) <= 30;
  const offen = fristen.filter((f) => f.status !== "erledigt");
  return (
    <section className="card fristen-card" aria-label="Offene Fristen">
      <table className="report-table stack-table fristen-table">
        <thead>
          <tr>
            <th scope="col">Datum</th>
            <th scope="col">Frist</th>
            <th scope="col">Art</th>
            <th scope="col">Aktion</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <Abschnitt titel="Überfällig" fristen={fristen.filter((f) => fristUeberfaellig(f, today))} today={today} dringend />
        <Abschnitt
          titel="Nächste 30 Tage"
          fristen={offen.filter((f) => f.datum >= today && bald(f))}
          today={today}
          leer="In den nächsten 30 Tagen ist nichts fällig."
        />
        <Abschnitt titel="Später" fristen={offen.filter((f) => !bald(f))} today={today} kurz />
      </table>
    </section>
  );
}

/** Erledigtes der letzten Zeit, eingeklappt unter den offenen Fristen (#355: Accordion statt <details>) */
export function ErledigteFristen({ fristen, today }: { fristen: Frist[]; today: string }) {
  const [offen, setOffen] = useState(false);
  const erledigt = fristen.filter((f) => f.status === "erledigt").reverse();
  if (erledigt.length === 0) return null;
  return (
    <Accordion>
      <EinklappAbschnitt
        id="fristen-erledigt"
        ebene={2}
        titel="Erledigt"
        kurz={`${erledigt.length} ${erledigt.length === 1 ? "Frist" : "Fristen"}`}
        offen={offen}
        onOffen={setOffen}
      >
        <div className="fristen-erledigt">
          <table className="report-table stack-table fristen-table">
            <tbody>
              {erledigt.map((f) => (
                <FristZeile key={f.id} frist={f} today={today} />
              ))}
            </tbody>
          </table>
        </div>
      </EinklappAbschnitt>
    </Accordion>
  );
}
