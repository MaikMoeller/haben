import {
  formatEuro,
  formatPercent,
  parsePercent,
  periodLabel,
  periodsLabel,
  RUECKLAGE_SATZ_MAX,
  type BasisPoints,
  type Cents,
  type Ruecklage,
} from "@haben/core";
import { Link, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, type ReactNode, useMemo, useState } from "react";
import { formatDate, formatZeitraumAbJahresanfang } from "../lib/format.ts";
import { darf, siehtSeite } from "../lib/rollen.ts";
import { useAction } from "../lib/use-action.ts";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import { saveRuecklageSatz } from "../server/functions/liquiditaet.ts";
import type { SteuerRuecklageBericht } from "../server/modules/liquiditaet/index.ts";
import { Field } from "./Field.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { ScrollTable } from "./ScrollTable.tsx";
import { Status } from "./Status.tsx";

/**
 * Steuer-Rücklage (#1629) auf der Seite Liquidität, nur im Einzelunternehmen: was für Einkommensteuer und Umsatzsteuer
 * zurückzulegen ist und ob die Konten reichen. Der Inhaber stellt den Prozentsatz ein, die Steuerberatung sieht ihn nur.
 */
export function SteuerRuecklageKarte({ bericht, heute, rolle }: { bericht: SteuerRuecklageBericht; heute: string; rolle: string }) {
  const { jahr, satz, ergebnis } = bericht;
  return (
    <section className="card" aria-labelledby="liq-ruecklage-titel">
      <h2 id="liq-ruecklage-titel">Steuer-Rücklage {jahr}</h2>
      <p className="small muted" style={{ margin: 0, maxWidth: 760 }}>
        Was du ungefähr für die Steuer zurücklegen solltest: dein Prozentsatz vom Gewinn, abzüglich gezahlter Vorauszahlungen, dazu die offene Umsatzsteuer.
        Eine Schätzung, kein Steuerbescheid: Haben berechnet die Einkommensteuer nicht und bucht hier nichts.
      </p>
      {ergebnis && satz !== null && (
        <>
          <Ergebnis fehlt={ergebnis.fehlt} />
          <div className="liq-ruecklage">
            <Rechnung bericht={bericht} ergebnis={ergebnis} satz={satz} heute={heute} />
            <Konten bericht={bericht} fehlt={ergebnis.fehlt} rolle={rolle} />
          </div>
          <Hinweise bericht={bericht} rolle={rolle} />
        </>
      )}
      {darf(rolle, "inhaber") ? <SatzForm bericht={bericht} /> : satz === null && <p style={{ margin: 0 }}>Noch kein Prozentsatz eingetragen.</p>}
    </section>
  );
}

/** „Gedeckt“ oder „Es fehlen …“; ohne bekannten Kontostand steht unter den Konten, was zu tun ist */
function Ergebnis({ fehlt }: Pick<Ruecklage, "fehlt">) {
  if (fehlt === null) return null;
  return (
    <p className="liq-ruecklage-ergebnis" style={{ margin: 0 }}>
      {fehlt > 0 ? (
        <Status tone="warn" emphasis="notice" inline>
          Es fehlen {formatEuro(fehlt)}
        </Status>
      ) : (
        <Status tone="ok" inline>
          Gedeckt
        </Status>
      )}
    </p>
  );
}

/** `stand`: ein Kontostand, im Minus in der Farbe für Gefahr (DESIGN.md); Abzüge in der Rechnung bleiben schwarz */
function Zeile({ name, betrag, stand = false }: { name: ReactNode; betrag: Cents | null; stand?: boolean }) {
  return (
    <tr>
      <th scope="row">{name}</th>
      <td className={stand && betrag !== null && betrag < 0 ? "num betrag-negativ" : "num"}>{betrag === null ? "unbekannt" : formatEuro(betrag)}</td>
    </tr>
  );
}

function Rechnung({ bericht, ergebnis, satz, heute }: { bericht: SteuerRuecklageBericht; ergebnis: Ruecklage; satz: BasisPoints; heute: string }) {
  const { jahr, gewinn, gezahlt, umsatzsteuer, sondervorauszahlungen } = bericht;
  return (
    <ScrollTable className="report-table" aria-label="Zurückzulegen">
      <tbody>
        <Zeile name={`Gewinn ${formatZeitraumAbJahresanfang(heute)}`} betrag={gewinn} />
        <Zeile name={`Davon ${formatPercent(satz)}`} betrag={ergebnis.anteil} />
        <Zeile name={`Gezahlte Vorauszahlungen ${jahr}`} betrag={-gezahlt} />
        <Zeile name="Noch für die Einkommensteuer" betrag={ergebnis.einkommensteuer} />
        <Zeile name={umsatzsteuer.bis ? `Offene Umsatzsteuer bis ${periodLabel(umsatzsteuer.bis)}` : "Offene Umsatzsteuer"} betrag={umsatzsteuer.betrag} />
        {sondervorauszahlungen.map((s) => (
          <Zeile key={s.jahr} name={`USt-Sondervorauszahlung ${s.jahr}`} betrag={s.betrag} />
        ))}
      </tbody>
      <tfoot>
        <Zeile name="Zurückzulegen" betrag={ergebnis.bedarf} />
      </tfoot>
    </ScrollTable>
  );
}

function Konten({ bericht, fehlt, rolle }: { bericht: SteuerRuecklageBericht; fehlt: Cents | null; rolle: string }) {
  const { konten, vorhanden } = bericht;
  if (konten.length === 0)
    return (
      <p className="small" style={{ margin: 0 }}>
        Kein Konto hat den Zweck „Steuerkonto“ oder „Rücklagen“, deshalb fehlt der Vergleich mit dem Kontostand. Den Zweck legst du unter Bank bei „Name und
        Zweck“ fest.
        {siehtSeite(rolle, "/bank") && (
          <>
            {" "}
            <Link to="/bank">Zur Bank</Link>
          </>
        )}
      </p>
    );
  return (
    <ScrollTable className="report-table" aria-label="Steuer- und Rücklagekonten">
      <tbody>
        {konten.map((k) => (
          <Zeile key={k.id} name={k.datum && k.stand !== null ? `${k.name}, Stand ${formatDate(k.datum)}` : k.name} betrag={k.stand} stand />
        ))}
      </tbody>
      {vorhanden !== null && fehlt !== null && (
        <tfoot>
          <Zeile name="Vorhanden" betrag={vorhanden} stand />
        </tfoot>
      )}
    </ScrollTable>
  );
}

/** Was die Schätzung nicht weiß, das Wichtigste zuerst */
export function ruecklageHinweise({ jahr, gezahlt, keineVorauszahlungen, gewerbe, umsatzsteuer, konten, ergebnis }: SteuerRuecklageBericht): string[] {
  const { ohneVoranmeldung, laufendAb, befreitBis, befreit } = umsatzsteuer;
  return [
    ...(ohneVoranmeldung.length > 0
      ? [
          `Die Umsatzsteuer für ${periodsLabel(ohneVoranmeldung)} ist nach deinen Buchungen eingerechnet, weil die Voranmeldung noch fehlt. Schon anders abgegeben und bezahlt? Vermerke beides unter Umsatzsteuer.`,
        ]
      : []),
    ...(laufendAb ? [`Die Umsatzsteuer ab ${periodLabel(laufendAb)} ist noch nicht eingerechnet, weil der Zeitraum noch läuft.`] : []),
    ...(befreit ? ["Du gibst keine Umsatzsteuer-Voranmeldung ab: Die Umsatzsteuer kommt erst mit der Jahreserklärung und fehlt hier."] : []),
    ...(befreitBis
      ? [`Bis ${periodLabel(befreitBis)} warst du von der Voranmeldung befreit: Diese Umsatzsteuer kommt erst mit der Jahreserklärung und fehlt hier.`]
      : []),
    ...(keineVorauszahlungen && gezahlt === 0
      ? [`Nach deinen Angaben sind keine Vorauszahlungen festgesetzt. Die ganze Einkommensteuer für ${jahr} kommt dann auf einmal mit dem Bescheid.`]
      : []),
    ...(ergebnis && gezahlt > ergebnis.anteil ? ["Du hast mehr vorausgezahlt als deinen Anteil vom Gewinn. Die Umsatzsteuer mindert das nicht."] : []),
    ...konten.filter((k) => k.stand === null).map((k) => `Für ${k.name} kennt Haben keinen Kontostand; das Konto zählt hier nicht mit.`),
    "Abgezogen sind nur Einkommensteuer, Soli und Kirchensteuer, die im Bankabgleich zugeordnet sind. Was du von einem Privatkonto gezahlt hast, fehlt, auch wenn das Konto in Haben steht.",
    ...(gewerbe ? ["Gewerbesteuer ist nicht eingerechnet. Liegt dein Gewerbeertrag über dem Freibetrag, leg auch dafür etwas zurück."] : []),
    `Stehen für ${jahr - 1} noch der Steuerbescheid oder die Umsatzsteuer-Jahreserklärung aus, leg auch dafür etwas zurück.`,
  ];
}

function Hinweise({ bericht, rolle }: { bericht: SteuerRuecklageBericht; rolle: string }) {
  return (
    <ul className="small muted liq-hinweise">
      {ruecklageHinweise(bericht).map((h, i) => (
        <li key={h}>
          {h}
          {i === 0 && bericht.umsatzsteuer.ohneVoranmeldung.length > 0 && siehtSeite(rolle, "/umsatzsteuer") && (
            <>
              {" "}
              <Link to="/umsatzsteuer">Zur Voranmeldung</Link>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Eingabe des Felds: leer heißt kein Prozentsatz (satz null); fehler sagt, was zu tun ist */
export function ruecklageSatzEingabe(wert: string): { satz: BasisPoints | null; fehler: string | null } {
  if (wert.trim() === "") return { satz: null, fehler: null };
  const satz = parsePercent(wert);
  // Dieselbe Grenze wie die Server-Funktion, damit die Meldung am Feld steht
  if (satz === null || satz > RUECKLAGE_SATZ_MAX)
    return { satz: null, fehler: "Trag einen Prozentsatz von 0 bis 100 ein, etwa 32,5, oder lass das Feld leer." };
  return { satz, fehler: null };
}

function ergebnisText({ bedarf, fehlt }: Ruecklage): string {
  if (fehlt === null) return `Zurückzulegen: ${formatEuro(bedarf)}`;
  return fehlt > 0 ? `Es fehlen ${formatEuro(fehlt)}` : "Gedeckt";
}

/** Meldung nach dem Speichern mit dem Ergebnis: Es steht über dem Feld, am Handy außer Sicht und ohne Ansage */
export function ruecklageMeldung(satz: BasisPoints | null, bericht: SteuerRuecklageBericht): string {
  if (satz === null) return "Prozentsatz entfernt.";
  const { ergebnis } = bericht;
  if (!ergebnis) return "Prozentsatz gespeichert.";
  return `Prozentsatz gespeichert. ${ergebnisText(ergebnis)}.`;
}

function SatzForm({ bericht }: { bericht: SteuerRuecklageBericht }) {
  const { satz } = bericht;
  const router = useRouter();
  const save = useServerFn(saveRuecklageSatz);
  const { busy, notice, run } = useAction();
  const [wert, setWert] = useState(satz === null ? "" : formatPercent(satz).replace(/\s*%$/, ""));
  // Gespeicherter Satz; die Meldung dazu rechnet mit dem Bericht nach dem Speichern. Ein neues Objekt nur bei neuem Text:
  // NoticeBanner rollt bei jedem neuen zur Meldung.
  const [gespeichert, setGespeichert] = useState<{ satz: BasisPoints | null } | null>(null);
  const meldung = gespeichert && ruecklageMeldung(gespeichert.satz, bericht);
  const erfolg = useMemo(() => (meldung ? { tone: "ok" as const, text: meldung } : null), [meldung]);
  const eingabe = ruecklageSatzEingabe(wert);
  const { form, error, check } = useSubmitCheck({ ruecklageSatz: eingabe.fehler });

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!check()) return;
    setGespeichert(null);
    const ok = await run(async () => {
      await save({ data: { satz: eingabe.satz } });
      // Erst mit dem neuen Stand melden: Ohne sync lädt der Router im Hintergrund nach, und die Meldung nennte das alte Ergebnis
      await router.invalidate({ sync: true });
    });
    if (ok) setGespeichert({ satz: eingabe.satz });
  }

  return (
    <form ref={form} className="stack" style={{ gap: 12 }} onSubmit={(e) => void onSubmit(e)} noValidate>
      <div className="form-row liq-ruecklage-satz">
        <Field
          label="Anteil vom Gewinn (%)"
          hint="Für Einkommensteuer, Soli und Kirchensteuer. Anhaltspunkt: die Steuer aus dem letzten Bescheid geteilt durch den Gewinn jenes Jahres, wenn du keine anderen Einkünfte hattest. Leer heißt keine Berechnung."
          error={error("ruecklageSatz")}
        >
          {(control) => <input {...control} name="ruecklageSatz" inputMode="decimal" className="num" value={wert} onChange={(e) => setWert(e.target.value)} />}
        </Field>
      </div>
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          Speichern
        </button>
      </div>
      <NoticeBanner notice={notice ?? erfolg} />
    </form>
  );
}
