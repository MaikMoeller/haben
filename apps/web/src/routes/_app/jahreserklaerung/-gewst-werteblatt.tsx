import { formatEuro, type Gewerbesteuer, type GewstErklaerungsgrund } from "@haben/core";
import { ScrollTable } from "../../../components/ScrollTable.tsx";

type Steuer = Gewerbesteuer & {
  gewinn: number;
  /** Nur in der GbR (#2541) */
  sonderergebnis?: number;
  erklaerungsgruende: GewstErklaerungsgrund[];
};

/** Werteblatt der Gewerbesteuer, gemeinsam für die GbR (#2542) und das Einzelunternehmen (#3638) */
export function Werteblatt({
  year,
  s,
  hebesatz,
  vorschlag = false,
  gewinnLaut = "Gewinn laut Anlage EÜR",
}: {
  year: number;
  s: Steuer;
  hebesatz: number | undefined;
  vorschlag?: boolean;
  gewinnLaut?: string;
}) {
  const row = (label: string, cents: number, strong = false) => (
    <tr key={label}>
      <th scope="row" style={strong ? { fontWeight: 600 } : undefined}>
        {label}
      </th>
      <td className="num" style={strong ? { fontWeight: 600 } : undefined}>
        {formatEuro(cents)}
      </td>
    </tr>
  );
  return (
    <>
      <ScrollTable className="report-table">
        <tbody>
          {row(gewinnLaut, s.gewinn)}
          {Boolean(s.sonderergebnis) && row("+ Sonderergebnis der Gesellschafter (Sonderbetrieb)", s.sonderergebnis ?? 0)}
          {s.hinzurechnungen.map((z) =>
            row(
              `${z.text}: ${formatEuro(z.brutto)}${z.ohneSonderverguetungen ? ` (ohne ${formatEuro(z.ohneSonderverguetungen)} Sondervergütung)` : ""}, davon`,
              z.betrag,
            ),
          )}
          {s.hinzurechnungen.length > 0 && row("+ Hinzurechnung nach § 8 Nr. 1 GewStG: ein Viertel der Summe über 200.000 €", s.hinzurechnung)}
          {s.kuerzungen > 0 && row("− Kürzungen (§ 9 GewStG)", -s.kuerzungen)}
          {s.verlustabzug > 0 && row("− Gewerbeverlust (§ 10a GewStG)", -s.verlustabzug)}
          {row("− Freibetrag (§ 11 Abs. 1 Satz 3 Nr. 1 GewStG)", -s.freibetrag)}
          {row("Gewerbeertrag nach Freibetrag, auf volle 100 € abgerundet", s.gewerbeertrag, true)}
          {row("Steuermessbetrag 3,5 %", s.messbetrag)}
          {row(`Gewerbesteuer (Hebesatz ${hebesatz ?? ""} %)`, s.gewst, true)}
          {row(`Gewerbeverlust zum 31.12.${year}`, s.verlustvortrag)}
        </tbody>
      </ScrollTable>
      <p className="small" style={{ margin: 0 }}>
        {erklaerungText(year, s, vorschlag)}
      </p>
    </>
  );
}

/**
 * § 25 Abs. 1 GewStDV: Nr. 1 misst den Gewerbeertrag vor Gewerbeverlust und Freibetrag, nicht die Zeile darüber; Nr. 6 der
 * festgestellte Gewerbeverlust zum Ende des Vorjahres. Ohne beides bleibt Nr. 7 (das Finanzamt verlangt die Erklärung).
 */
export function erklaerungText(year: number, s: Pick<Steuer, "ertragVorVerlust" | "erklaerungsgruende">, vorschlag = false): string {
  const vorher = `Gewerbeertrag vor Gewerbeverlust und Freibetrag ${formatEuro(s.ertragVorVerlust)}`;
  if (vorschlag) {
    return `${vorher} laut Vorschlag. Prüfe den Gewerbeverlust zum 31.12.${year - 1} im Feststellungsbescheid und speichere die Angaben. Bei einem Gewerbeertrag über 24.500 € oder einem festgestellten Verlustvortrag ist die Erklärung Pflicht (§ 25 Abs. 1 Nr. 1 und 6 GewStDV).`;
  }
  const teile = [
    s.erklaerungsgruende.includes("gewerbeertrag") ? `${vorher}, mehr als 24.500 € (§ 25 Abs. 1 Nr. 1 GewStDV)` : null,
    s.erklaerungsgruende.includes("fehlbetrag") ? `Gewerbeverlust zum 31.12.${year - 1} festgestellt (§ 25 Abs. 1 Nr. 6 GewStDV)` : null,
  ].filter((t) => t !== null);
  if (teile.length > 0) return `Die Gewerbesteuererklärung ist abzugeben: ${teile.join("; ")}.`;
  return `${vorher}, nicht mehr als 24.500 €, und kein Gewerbeverlust zum 31.12.${year - 1}: Die Erklärung ist nur nötig, wenn das Finanzamt sie verlangt (§ 25 Abs. 1 Nr. 7 GewStDV). Für einen Verlust in ${year} gibst du sie ab, damit das Finanzamt ihn feststellt (§ 10a Satz 6 GewStG).`;
}
