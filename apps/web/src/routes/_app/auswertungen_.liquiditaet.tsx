import { tabTitel } from "../../lib/tab-titel.ts";
import {
  ALLE_KUNDEN,
  HORIZONTE,
  HORIZONT_KEYS,
  STANDARD_HORIZONT,
  SZENARIO_TAGE_MAX,
  SZENARIO_TAGE_STANDARD,
  addDays,
  type Horizont,
  type Vorschau,
} from "@haben/core";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { z } from "zod/mini";
import { BalanceChart } from "../../components/BalanceChart.tsx";
import { Field } from "../../components/Field.tsx";
import { LiquiditaetHinweise } from "../../components/LiquiditaetHinweise.tsx";
import { LiquiditaetKennzahlen, MindestbestandHinweis } from "../../components/LiquiditaetKennzahlen.tsx";
import { SzenarioHinweis, SzenarioWahl, szenarioKunde } from "../../components/LiquiditaetSzenario.tsx";
import { LiquiditaetVerlauf } from "../../components/LiquiditaetVerlauf.tsx";
import { LohnVorschauKarte } from "../../components/LohnVorschauKarte.tsx";
import { ZahlungsverhaltenKarte } from "../../components/ZahlungsverhaltenKarte.tsx";
import { MindestbestandKarte } from "../../components/MindestbestandKarte.tsx";
import { SteuerRuecklageKarte } from "../../components/SteuerRuecklageKarte.tsx";
import { darf } from "../../lib/rollen.ts";
import { getLiquiditaet, getSteuerRuecklage } from "../../server/functions/liquiditaet.ts";
import styles from "../../styles/auswertungen.css?url";
import liquiditaetStyles from "../../styles/liquiditaet.css?url";

/*
 * Liquiditätsvorschau (#1381): Kontostand heute und was bis zum Ende des Horizonts kommt und geht, als Kurve und als Tabelle
 * je Woche bzw. Monat. Horizont, überfällige Forderungen, Skonto-Termin, Szenario (#2539) und der aufgeklappte Zeitraum
 * stehen in der Adresse, damit die Ansicht als Link weitergegeben werden kann.
 */

const search = z.object({
  horizont: z.optional(z.enum(HORIZONT_KEYS)),
  /** false: überfällige Forderungen nicht einrechnen */
  ueberfaellige: z.optional(z.boolean()),
  /** true: Verbindlichkeiten zum Skonto-Termin (#2538); ab Werk aus, steht nur eingeschaltet in der Adresse */
  skonto: z.optional(z.boolean()),
  /** Szenario „Kunde zahlt später“ (#2539): ID des Kontakts oder alle Kunden */
  szenario: z.optional(z.union([z.literal(ALLE_KUNDEN), z.uuid()])),
  tage: z.optional(z.int().check(z.gte(1), z.lte(SZENARIO_TAGE_MAX))),
  /** Erster Tag des aufgeklappten Zeitraums */
  zeitraum: z.optional(z.string().check(z.regex(/^\d{4}-\d{2}-\d{2}$/))),
});
type Suche = z.infer<typeof search>;

export const Route = createFileRoute("/_app/auswertungen_/liquiditaet")({
  validateSearch: search,
  loaderDeps: ({ search: { zeitraum: _, ...ansicht } }) => ansicht,
  loader: async ({ deps: { horizont = STANDARD_HORIZONT, ueberfaellige = true, skonto = false, szenario, tage = SZENARIO_TAGE_STANDARD } }) => {
    const [liquiditaet, ruecklage] = await Promise.all([
      getLiquiditaet({ data: { horizont, ueberfaellige, skonto, szenario: szenario ? { kunde: szenario, tage } : undefined } }),
      getSteuerRuecklage(),
    ]);
    return { ...liquiditaet, ruecklage };
  },
  head: () => ({ meta: [{ title: tabTitel("Liquiditätsvorschau") }], links: [styles, liquiditaetStyles].map((href) => ({ rel: "stylesheet", href })) }),
  component: LiquiditaetPage,
});

function LiquiditaetPage() {
  const { vorschau, szenario, kunden, konten, mindestbestand, hinweise, lohn, zahlungsverhalten, ruecklage } = Route.useLoaderData();
  // Ohne bekannten Kontostand startet die Vorschau bei 0 €; dann warnt sie nicht (wie berichtUnterschreitung am Server)
  const warnenUnter = konten.bekannt ? mindestbestand : null;
  const { user } = Route.useRouteContext();
  const suche = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const horizont = suche.horizont ?? STANDARD_HORIZONT;
  const ueberfaellige = suche.ueberfaellige ?? true;
  const skonto = suche.skonto ?? false;
  const tage = suche.tage ?? SZENARIO_TAGE_STANDARD;
  const mit = szenario?.vorschau ?? null;
  const neu = (s: Partial<Suche>) => navigate({ search: { ...suche, zeitraum: undefined, ...s }, resetScroll: false });

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link to="/auswertungen">Auswertungen</Link> › Vorschau
          </div>
          <h1>Liquiditätsvorschau</h1>
        </div>
        <div className="actions liq-wahl">
          <Field label="Horizont">
            {(control) => (
              <select {...control} value={horizont} onChange={(e) => neu({ horizont: e.target.value as Horizont })}>
                {HORIZONT_KEYS.map((h) => (
                  <option key={h} value={h}>
                    {HORIZONTE[h].label}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <label className="checkbox">
            <input type="checkbox" checked={ueberfaellige} onChange={(e) => neu({ ueberfaellige: e.target.checked ? undefined : false })} />
            Überfällige Forderungen einrechnen
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={skonto} onChange={(e) => neu({ skonto: e.target.checked ? true : undefined })} />
            Verbindlichkeiten zum Skonto-Termin
          </label>
          <Link className="btn" to="/auswertungen/liquiditaet/rueckblick">
            Rückblick
          </Link>
        </div>
      </div>

      <LiquiditaetHinweise konten={konten} weitere={hinweise} rolle={user.role} />
      {warnenUnter !== null && <MindestbestandHinweis vorschau={vorschau} szenario={mit} mindestbestand={warnenUnter} />}
      <LiquiditaetKennzahlen vorschau={vorschau} szenario={mit} konten={konten} />

      <section className="card liq-kurve" aria-labelledby="liq-kurve-titel">
        <h2 id="liq-kurve-titel">Kontostand je Tag</h2>
        <SzenarioWahl kunden={kunden} kunde={suche.szenario} tage={tage} onChange={(s) => neu({ szenario: s?.kunde, tage: s?.tage })} />
        {/* Steht immer da: Eine Live-Region sagt nur an, was sich in ihr ändert; aria-atomic: den ganzen Satz, nicht nur die neue Zahl */}
        <div aria-live="polite" aria-atomic="true">
          {szenario && suche.szenario && (
            <SzenarioHinweis name={szenarioKunde(kunden, suche.szenario)} tage={tage} bis={vorschau.bis} nachDemEnde={szenario.nachDemEnde} />
          )}
        </div>
        <BalanceChart
          title="Liquiditätsvorschau"
          from={vorschau.heute}
          to={addDays(vorschau.bis, 1)}
          start={vorschau.start}
          points={kurve(vorschau)}
          vergleich={mit ? { points: kurve(mit), name: "Im Szenario", basis: "Ohne Szenario" } : undefined}
          grenze={mindestbestand === null ? undefined : { value: mindestbestand, label: "Mindestbestand" }}
        />
      </section>

      <section className="card" aria-labelledby="liq-verlauf-titel">
        <h2 id="liq-verlauf-titel">{mit ? "Verlauf im Szenario" : "Verlauf"}</h2>
        <p className="small muted">
          Eigene Vorschau aus Kontoständen, offenen Posten, Abschlägen aus Zahlungsplänen, Dauerbelegen, wiederkehrenden Rechnungen, Umsatzsteuer,
          Vorauszahlungen, Nachzahlungen der Vorjahre, Darlehensraten und Löhnen samt Lohnsteuer und Beiträgen; sie bucht nichts. Sicherheit: fest heißt Betrag
          und Termin stehen, erwartet heißt der Betrag kommt aus Rechnung, Voranmeldung, Vorlage, Abrechnung oder letzter Zahlung, ob und wann er fließt, ist
          offen, geschätzt heißt Haben hat ihn gerechnet. Ein Zeitraum öffnet seine Posten.
        </p>
        <LiquiditaetVerlauf
          vorschau={mit ?? vorschau}
          ohneSzenario={mit ? vorschau : undefined}
          offen={suche.zeitraum}
          rolle={user.role}
          mindestbestand={warnenUnter}
        />
      </section>

      {ruecklage && <SteuerRuecklageKarte bericht={ruecklage} heute={vorschau.heute} rolle={user.role} />}
      {/* Neu je Ansicht: Die Meldung nach dem Speichern gilt für den Horizont, in dem gespeichert wurde */}
      <MindestbestandKarte
        key={`${horizont}:${ueberfaellige}:${skonto}`}
        mindestbestand={mindestbestand}
        vorschau={konten.bekannt ? vorschau : null}
        aendern={darf(user.role, "inhaber")}
      />
      <LohnVorschauKarte schalter={lohn} aendern={darf(user.role, "inhaber")} />
      <ZahlungsverhaltenKarte aktiv={zahlungsverhalten} aendern={darf(user.role, "inhaber")} />
    </>
  );
}

/** Für den Tooltip der Kurve: was an dem Tag fließt, höchstens drei Posten */
function tagesText(vorschau: Vorschau, datum: string): string {
  const posten = vorschau.zeitraeume.flatMap((z) => z.posten).filter((p) => p.datum === datum);
  const texte = posten.slice(0, 3).map((p) => p.text);
  return posten.length > 3 ? `${texte.join(", ")} und ${posten.length - 3} weitere` : texte.join(", ");
}

const kurve = (vorschau: Vorschau) => vorschau.verlauf.map((s) => ({ date: s.datum, value: s.stand, label: tagesText(vorschau, s.datum) }));
