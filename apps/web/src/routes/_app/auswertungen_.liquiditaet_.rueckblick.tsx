import { aufnahmeNichtGefundenText } from "@haben/core";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { z } from "zod/mini";
import { Field } from "../../components/Field.tsx";
import { LiquiditaetRueckblick, RueckblickLeer } from "../../components/LiquiditaetRueckblick.tsx";
import { formatDate } from "../../lib/format.ts";
import { rueckblickExportAdresse } from "../../lib/liquiditaet-export.ts";
import { tabTitel } from "../../lib/tab-titel.ts";
import { getLiquiditaetsRueckblick } from "../../server/functions/liquiditaet.ts";
import styles from "../../styles/auswertungen.css?url";
import liquiditaetStyles from "../../styles/liquiditaet.css?url";

/*
 * Rückblick der Liquiditätsvorschau (#2539): eine wöchentliche Momentaufnahme gegen den tatsächlichen Verlauf der Konten.
 * Aufnahme und Raster stehen in der Adresse; ohne Aufnahme wählt der Server eine, die schon einige Wochen zurückliegt.
 */

const search = z.object({
  /** Tag der Aufnahme */
  aufnahme: z.optional(z.iso.date()),
  /** Steht nur in der Adresse, wenn nicht je Woche */
  raster: z.optional(z.enum(["monat"])),
});
type Suche = z.infer<typeof search>;

export const Route = createFileRoute("/_app/auswertungen_/liquiditaet_/rueckblick")({
  validateSearch: search,
  loaderDeps: ({ search: { aufnahme, raster } }) => ({ aufnahme, raster }),
  loader: ({ deps: { aufnahme, raster } }) => getLiquiditaetsRueckblick({ data: { aufnahme, raster: raster ?? "woche" } }),
  head: () => ({ meta: [{ title: tabTitel("Liquidität: Rückblick") }], links: [styles, liquiditaetStyles].map((href) => ({ rel: "stylesheet", href })) }),
  component: RueckblickPage,
});

function RueckblickPage() {
  const { aufnahmen, rueckblick, hinweise } = Route.useLoaderData();
  const { user } = Route.useRouteContext();
  const suche = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const raster = suche.raster ?? "woche";
  const neu = (s: Partial<Suche>) => navigate({ search: { ...suche, ...s }, resetScroll: false });
  const alleHinweise = [
    ...(suche.aufnahme && rueckblick && suche.aufnahme !== rueckblick.datum ? [aufnahmeNichtGefundenText(suche.aufnahme, rueckblick.datum)] : []),
    ...hinweise,
  ];

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link to="/auswertungen">Auswertungen</Link> › <Link to="/auswertungen/liquiditaet">Liquidität</Link>
          </div>
          <h1>Rückblick</h1>
        </div>
        {rueckblick && (
          <div className="actions liq-wahl">
            <Field label="Vorschau vom">
              {(control) => (
                <select {...control} value={rueckblick.datum} onChange={(e) => neu({ aufnahme: e.target.value })}>
                  {aufnahmen.map((tag) => (
                    <option key={tag} value={tag}>
                      {formatDate(tag)}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label="Vergleich je">
              {(control) => (
                <select {...control} value={raster} onChange={(e) => neu({ raster: e.target.value === "monat" ? "monat" : undefined })}>
                  <option value="woche">Woche</option>
                  <option value="monat">Monat</option>
                </select>
              )}
            </Field>
            {/* Export (#2539): die gewählte Aufnahme und das Raster als CSV oder PDF (A4 quer), ohne Dialog */}
            <a className="btn" href={rueckblickExportAdresse("csv", { aufnahme: rueckblick.datum, raster })} download>
              CSV
            </a>
            <a className="btn" href={rueckblickExportAdresse("pdf", { aufnahme: rueckblick.datum, raster })} download>
              PDF
            </a>
          </div>
        )}
      </div>

      {rueckblick && (
        <p className="visually-hidden" role="status">
          Vorschau vom {formatDate(rueckblick.datum)}, Vergleich je {raster === "monat" ? "Monat" : "Woche"}
        </p>
      )}
      {alleHinweise.length > 0 && (
        <div className="banner banner-info" role="note">
          {alleHinweise.length === 1 ? (
            alleHinweise[0]
          ) : (
            <ul className="liq-hinweise">
              {alleHinweise.map((h) => (
                <li key={h}>{h}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {rueckblick ? <LiquiditaetRueckblick rueckblick={rueckblick} raster={raster} rolle={user.role} /> : <RueckblickLeer />}
    </>
  );
}
