import { formatEuro, MONTHS } from "@haben/core";
import { Link, useNavigate } from "@tanstack/react-router";
import { Field } from "../../components/Field.tsx";
import { BuchungLink } from "../../components/Ledger.tsx";
import { ScrollTable } from "../../components/ScrollTable.tsx";
import { JahrAuswahl } from "../../components/Zeitraumwahl.tsx";
import { formatDate } from "../../lib/format.ts";
import { naheJahre } from "../../lib/jahre.ts";
import type { getSphaerenBericht } from "../../server/functions/reports.ts";

type Bericht = NonNullable<Awaited<ReturnType<typeof getSphaerenBericht>>>;
type Gruppe = Bericht["gruppen"][number]["gruppe"];
type Suche = { sphaeren: "ja"; jahr: number; monat?: number };

/** Sphärenbericht (#497): Ertrag, Aufwand und Ergebnis je Sphäre, mit Durchstieg zu den Buchungszeilen */
export function SphaerenAnsicht({ data, jahr, monat, gruppe, seite }: { data: Bericht; jahr: number; monat?: number; gruppe?: Gruppe; seite: number }) {
  const navigate = useNavigate();
  const suche = { sphaeren: "ja" as const, jahr, monat };
  const auswahl = data.gruppen.find((g) => g.gruppe === gruppe);
  return (
    <>
      <header className="page-head">
        <div>
          <Link to="/auswertungen" search={{ jahr }}>
            Auswertungen
          </Link>
          <h1>Sphären</h1>
        </div>
        <div className="actions">
          <JahrAuswahl jahr={jahr} jahre={naheJahre(jahr)} onWahl={(neu) => void navigate({ to: "/auswertungen", search: { ...suche, jahr: neu, gruppe } })} />
          <Field label="Zeitraum" hideLabel>
            {(control) => (
              <select
                {...control}
                value={monat ?? ""}
                onChange={(e) => void navigate({ to: "/auswertungen", search: { ...suche, monat: Number(e.target.value) || undefined, gruppe } })}
              >
                <option value="">Gesamtes Jahr</option>
                {MONTHS.map((name, i) => (
                  <option key={name} value={i + 1}>
                    {name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
      </header>
      <SphaerenSummen data={data} suche={suche} gruppe={gruppe} />
      {auswahl && <SphaerenBuchungen data={data} name={auswahl.name} suche={suche} gruppe={auswahl.gruppe} seite={seite} />}
    </>
  );
}

function SphaerenSummen({ data, suche, gruppe }: { data: Bericht; suche: Suche; gruppe?: Gruppe }) {
  return (
    <section className="card" aria-labelledby="sphaeren-summen">
      <h2 id="sphaeren-summen">Ertrag und Aufwand je Sphäre</h2>
      <p className="muted small">
        Nach Buchungsdatum, aus der KOST1-Kennung jeder Buchungszeile. Die Summe ist das Ergebnis der GuV im selben Zeitraum. Der reine Ausgleich einer
        Forderung oder Verbindlichkeit ändert das Ergebnis nicht.
      </p>
      <ScrollTable className="report-table">
        <thead>
          <tr>
            <th scope="col">Sphäre</th>
            <th scope="col" className="amount">
              Ertrag
            </th>
            <th scope="col" className="amount">
              Aufwand
            </th>
            <th scope="col" className="amount">
              Ergebnis
            </th>
          </tr>
        </thead>
        <tbody>
          {data.gruppen.map((g) => (
            <tr key={g.gruppe}>
              <td>
                <Link to="/auswertungen" search={{ ...suche, gruppe: g.gruppe }} aria-current={g.gruppe === gruppe ? "true" : undefined}>
                  {g.name}
                </Link>
              </td>
              <td className="amount">{formatEuro(g.ertrag)}</td>
              <td className="amount">{formatEuro(g.aufwand)}</td>
              <td className="amount">{formatEuro(g.ergebnis)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Ergebnis der GuV</th>
            <td className="amount">{formatEuro(data.gesamt.ertrag)}</td>
            <td className="amount">{formatEuro(data.gesamt.aufwand)}</td>
            <td className="amount">{formatEuro(data.gesamt.ergebnis)}</td>
          </tr>
        </tfoot>
      </ScrollTable>
    </section>
  );
}

function SphaerenBuchungen({ data, name, suche, gruppe, seite }: { data: Bericht; name: string; suche: Suche; gruppe: Gruppe; seite: number }) {
  return (
    <section className="card" aria-labelledby="sphaeren-einzelbuchungen">
      <h2 id="sphaeren-einzelbuchungen">Buchungen · {name}</h2>
      {data.buchungen.length === 0 ? (
        <p className="muted">Keine Buchungen in diesem Zeitraum.</p>
      ) : (
        <ScrollTable className="report-table">
          <thead>
            <tr>
              <th scope="col">Datum</th>
              <th scope="col">Buchung</th>
              <th scope="col">Konto</th>
              <th scope="col">KOST1</th>
              <th scope="col" className="amount">
                Ertrag
              </th>
              <th scope="col" className="amount">
                Aufwand
              </th>
            </tr>
          </thead>
          <tbody>
            {data.buchungen.map((b) => (
              <tr key={b.id}>
                <td>{formatDate(b.datum)}</td>
                <td>
                  <BuchungLink id={b.buchungId} date={b.datum}>
                    {b.text || "Buchung öffnen"}
                  </BuchungLink>
                </td>
                <td>{b.konto}</td>
                <td className="mono">{b.kost1 ?? ""}</td>
                <td className="amount">{b.art === "ertrag" ? formatEuro(b.betrag) : ""}</td>
                <td className="amount">{b.art === "aufwand" ? formatEuro(b.betrag) : ""}</td>
              </tr>
            ))}
          </tbody>
        </ScrollTable>
      )}
      {(seite > 1 || data.weitere) && (
        <nav className="actions" aria-label="Seiten der Sphärenbuchungen">
          {seite > 1 && (
            <Link className="btn" to="/auswertungen" search={{ ...suche, gruppe, seite: seite - 1 }}>
              Zurück
            </Link>
          )}
          {data.weitere && (
            <Link className="btn" to="/auswertungen" search={{ ...suche, gruppe, seite: seite + 1 }}>
              Weitere Buchungen
            </Link>
          )}
        </nav>
      )}
    </section>
  );
}
