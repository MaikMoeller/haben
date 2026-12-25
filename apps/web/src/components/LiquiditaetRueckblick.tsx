import { addDays, formatEuro, RUECKBLICK_GRUPPEN, type Raster, type Rueckblick, type RueckblickZeitraum } from "@haben/core";
import { Link } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { formatDate } from "../lib/format.ts";
import { siehtSeite } from "../lib/rollen.ts";
import { BalanceChart } from "./BalanceChart.tsx";
import { KennzahlKarte } from "./KennzahlKarte.tsx";
import { zeitraumText } from "./LiquiditaetVerlauf.tsx";
import { ScrollTable } from "./ScrollTable.tsx";

/*
 * Rückblick der Liquiditätsvorschau (#2539): vorhergesagter gegen tatsächlichen Kontostand als Kennzahlen, Kurve und Tabelle je
 * Woche bzw. Monat, dazwischen je Gruppe, woher die Abweichung kommt. Die Tabellen nennen die Stände der Kurve je Zeitraum; die
 * Richtung steht im Vorzeichen und in Worten. Am Handy stehen die Beträge unter ihrem Namen (data-label, liquiditaet.css).
 */

/** Abweichung mit Vorzeichen, auch dem Plus */
const mitVorzeichen = (cent: number) => (cent > 0 ? `+${formatEuro(cent)}` : formatEuro(cent));

const abweichungText = (cent: number) => (cent === 0 ? "wie vorhergesagt" : `${cent < 0 ? "niedriger" : "höher"} als vorhergesagt`);

export function LiquiditaetRueckblick({ rueckblick, raster, rolle }: { rueckblick: Rueckblick; raster: Raster; rolle: string }) {
  const letzter = rueckblick.tage.at(-1);
  return (
    <>
      {letzter && (
        <>
          <div className="grid-3 liq-kennzahlen">
            <KennzahlKarte label="Vorhergesagt" cent={letzter.erwartet} detail={`für den ${formatDate(letzter.datum)}`} />
            <KennzahlKarte label="Tatsächlich" cent={letzter.tatsaechlich} detail={`am ${formatDate(letzter.datum)}`} />
            <KennzahlKarte
              label="Abweichung"
              cent={letzter.tatsaechlich - letzter.erwartet}
              detail={`Kontostand ${abweichungText(letzter.tatsaechlich - letzter.erwartet)}`}
            />
          </div>
          <RueckblickKurve rueckblick={rueckblick} bis={letzter.datum} />
        </>
      )}
      {rueckblick.gruende && letzter && <Gruende letzterTag={letzter.datum} gruende={rueckblick.gruende} start={rueckblick.start} rolle={rolle} />}
      <Zeitraeume rueckblick={rueckblick} raster={raster} />
    </>
  );
}

/** Vergleich je Woche bzw. Monat; was noch nicht bekannt ist, steht erst auf Wunsch darin, sonst besteht die Tabelle vor allem aus Lücken */
function Zeitraeume({ rueckblick: { datum, zeitraeume }, raster }: { rueckblick: Rueckblick; raster: Raster }) {
  const [alle, setAlle] = useState(false);
  const bekannt = zeitraeume.filter((z) => z.tatsaechlich !== null);
  const weitere = bekannt.length === 0 ? 0 : zeitraeume.length - bekannt.length;
  const weitereText =
    raster === "woche" ? (weitere === 1 ? "weitere Woche" : `${weitere} weitere Wochen`) : weitere === 1 ? "weiteren Monat" : `${weitere} weitere Monate`;
  return (
    <section className="card" aria-labelledby="liq-vergleich-titel">
      <h2 id="liq-vergleich-titel">{raster === "woche" ? "Vergleich je Woche" : "Vergleich je Monat"}</h2>
      <p className="small muted">Kontostand am letzten Tag des Zeitraums, vorhergesagt am {formatDate(datum)}.</p>
      <Vergleich erste={raster === "woche" ? "Woche" : "Monat"} name="Vorhergesagter und tatsächlicher Kontostand">
        {(alle || weitere === 0 ? zeitraeume : bekannt).map((z) => (
          <ZeitraumZeile key={z.von} z={z} raster={raster} />
        ))}
      </Vergleich>
      {weitere > 0 && (
        <div className="actions">
          <button type="button" className="btn btn-sm" aria-expanded={alle} onClick={() => setAlle(!alle)}>
            {weitereText} {alle ? "ausblenden" : "zeigen"}
          </button>
        </div>
      )}
    </section>
  );
}

/** Nur bis zum letzten bekannten Tag: Danach zöge die Kurve den tatsächlichen Stand waagrecht weiter */
function RueckblickKurve({ rueckblick: { datum, start, tage }, bis }: { rueckblick: Rueckblick; bis: string }) {
  const punkte = (stand: "erwartet" | "tatsaechlich") =>
    tage.map((t) => ({ date: t.datum, value: t[stand], label: `Abweichung ${mitVorzeichen(t.tatsaechlich - t.erwartet)}` }));
  return (
    <section className="card" aria-labelledby="liq-rueckblick-kurve">
      <h2 id="liq-rueckblick-kurve">Kontostand je Tag</h2>
      <BalanceChart
        title="Rückblick"
        from={datum}
        to={addDays(bis, 1)}
        start={start.tatsaechlich ?? start.erwartet}
        points={punkte("tatsaechlich")}
        vergleich={{ points: punkte("erwartet"), name: "Vorhergesagt", basis: "Tatsächlich" }}
      />
    </section>
  );
}

/** Tabelle mit den Spalten beider Vergleiche */
function Vergleich({ erste, name, children, fuss }: { erste: string; name: string; children: ReactNode; fuss?: ReactNode }) {
  return (
    <ScrollTable className="report-table liq-vergleich">
      <caption className="visually-hidden">{name}</caption>
      <thead>
        <tr>
          <th scope="col">{erste}</th>
          <th scope="col" className="num">
            Vorhergesagt
          </th>
          <th scope="col" className="num">
            Tatsächlich
          </th>
          <th scope="col" className="num">
            Abweichung
          </th>
        </tr>
      </thead>
      <tbody>{children}</tbody>
      {fuss && <tfoot>{fuss}</tfoot>}
    </ScrollTable>
  );
}

function Betraege({ erwartet, tatsaechlich }: { erwartet: number; tatsaechlich: number | null }) {
  return (
    <>
      <td className="num" data-label="Vorhergesagt">
        {formatEuro(erwartet)}
      </td>
      <td className="num" data-label="Tatsächlich">
        {tatsaechlich === null ? <span className="muted">noch nicht bekannt</span> : formatEuro(tatsaechlich)}
      </td>
      <td className="num" data-label="Abweichung">
        {tatsaechlich === null ? "–" : mitVorzeichen(tatsaechlich - erwartet)}
      </td>
    </>
  );
}

function ZeitraumZeile({ z, raster }: { z: RueckblickZeitraum; raster: Raster }) {
  return (
    <tr>
      <th scope="row">
        {zeitraumText(z, raster)}
        {z.stichtag !== z.bis && <div className="small muted">Stand {formatDate(z.stichtag).slice(0, 6)}</div>}
      </th>
      <Betraege erwartet={z.erwartet} tatsaechlich={z.tatsaechlich} />
    </tr>
  );
}

function Gruende({
  gruende: { bis, start, zeilen, abweichung },
  start: stand,
  letzterTag,
  rolle,
}: {
  gruende: NonNullable<Rueckblick["gruende"]>;
  start: Rueckblick["start"];
  /** Bis dahin reichen die Kennzahlen */
  letzterTag: string;
  rolle: string;
}) {
  const groesste = zeilen.find((z) => z.abweichung !== 0);
  const offen = zeilen.some((z) => z.gruppe === "offen");
  return (
    <section className="card" aria-labelledby="liq-gruende-titel">
      <h2 id="liq-gruende-titel">Woher die Abweichung bis {formatDate(bis)} kommt</h2>
      <p>
        {groesste
          ? `Größte Abweichung: ${RUECKBLICK_GRUPPEN[groesste.gruppe]}. Der Kontostand liegt dadurch ${formatEuro(Math.abs(groesste.abweichung))} ${abweichungText(groesste.abweichung)}.`
          : start === 0
            ? "Es kam alles wie vorhergesagt."
            : "Nur der Startstand wich ab."}
      </p>
      <p className="small muted">
        Gezählt sind nur ganze Wochen{letzterTag > bis && `, die Kennzahlen oben reichen bis ${formatDate(letzterTag)}`}. Zu ihrer Gruppe zählt eine Zahlung,
        sobald sie im Bankabgleich zugeordnet ist.
        {offen && siehtSeite(rolle, "/bank") && (
          <>
            {" "}
            <Link to="/bank" search={{ konto: "alle" }}>
              Zur Bank
            </Link>
          </>
        )}
      </p>
      <Vergleich
        erste="Gruppe"
        name={`Abweichung je Gruppe bis ${formatDate(bis)}`}
        fuss={
          <tr>
            <th scope="row">Abweichung am {formatDate(bis)}</th>
            <td colSpan={2} />
            <td className="num" data-label="Abweichung">
              {mitVorzeichen(abweichung)}
            </td>
          </tr>
        }
      >
        {start !== 0 && (
          <tr>
            <th scope="row">
              Startstand
              <div className="small muted">Stand vor der Aufnahme nachträglich geändert</div>
            </th>
            <Betraege erwartet={stand.erwartet} tatsaechlich={stand.tatsaechlich} />
          </tr>
        )}
        {zeilen.map((z) => (
          <tr key={z.gruppe}>
            <th scope="row">{RUECKBLICK_GRUPPEN[z.gruppe]}</th>
            <Betraege erwartet={z.erwartet} tatsaechlich={z.tatsaechlich} />
          </tr>
        ))}
      </Vergleich>
    </section>
  );
}

/** Noch keine Aufnahme: Sie entstehen von selbst, hier ist nichts zu tun */
export function RueckblickLeer() {
  return (
    <section className="card">
      <h2>Noch nichts zu vergleichen</h2>
      <p>
        Haben hält einmal je Woche fest, was die Vorschau für die nächsten 13 Wochen erwartet. Ab der ersten Aufnahme steht hier, wie weit der tatsächliche
        Kontostand davon abwich.
      </p>
      <p className="small muted">
        Die Aufnahme entsteht von selbst, sobald Haben einen Kontostand kennt. Ohne den Zeitplaner des Servers gibt es keine und damit keinen Rückblick.
      </p>
    </section>
  );
}
