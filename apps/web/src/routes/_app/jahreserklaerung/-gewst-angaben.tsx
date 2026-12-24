import { formatEuro, HOECHSTER_HEBESATZ, mindestHebesatz, parseEuro, parseWholePercent } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { type ChangeEvent, type FormEvent, useState } from "react";
import { Field } from "../../../components/Field.tsx";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { useAction } from "../../../lib/use-action.ts";
import { useSubmitCheck } from "../../../lib/use-submit-check.ts";

/**
 * § 9 Nr. 1 Satz 1 GewStG: ab dem Erhebungszeitraum 2025 die als Betriebsausgabe erfasste Grundsteuer (§ 36 Abs. 4b GewStG,
 * Fassung durch Art. 9 des Gesetzes vom 2. Dezember 2024, BGBl. 2024 I Nr. 387). Für frühere Jahre nennt der Hinweis nur,
 * dass eine andere Kürzung galt; ihr Wortlaut ist hier nicht nachgeschlagen.
 */
export const kuerzungenHinweis = (year: number) =>
  year >= 2025
    ? "Summe; für eigenen Grundbesitz im Betriebsvermögen die als Betriebsausgabe gebuchte Grundsteuer."
    : "Summe; für eigenen Grundbesitz galt vor 2025 eine andere Kürzung (§ 9 Nr. 1 GewStG in der bis 2024 geltenden Fassung).";

const euroInput = (cents: number | undefined) => (cents === undefined ? "" : formatEuro(cents).replace(/\s*€$/, ""));
const betrag = (text: string) => (text.trim() === "" ? 0 : (parseEuro(text) ?? 0));

/** Höchster Betrag, den der Server annimmt (gewerbesteuer-angaben.ts): 1 Mrd. € */
const HOECHSTER_BETRAG = 100_000_000_000;

/** Ein Betrag in Euro, leer ist 0 */
function euroFehler(text: string): string | null {
  if (text.trim() === "") return null;
  const cents = parseEuro(text);
  if (cents === null || cents < 0) return "Betrag in Euro, nicht negativ, etwa 1.200,00.";
  return cents > HOECHSTER_BETRAG ? "Betrag zu groß." : null;
}

/** Prüfung der Felder mit denselben Grenzen wie der Server; leer ist bei den Beträgen 0 */
export function gewstFehler(year: number, felder: { hebesatz: string; verlustvortrag: string; kuerzungen: string; gewstBescheid?: string }) {
  const hebesatz = parseWholePercent(felder.hebesatz);
  return {
    hebesatz:
      hebesatz === null
        ? "Hebesatz in ganzen Prozent eintragen, etwa 400."
        : hebesatz < mindestHebesatz(year)
          ? `Der Hebesatz beträgt ${year} mindestens ${mindestHebesatz(year)} %.`
          : hebesatz > HOECHSTER_HEBESATZ
            ? `Hebesatz bitte prüfen: höchstens ${HOECHSTER_HEBESATZ} %.`
            : null,
    verlustvortrag: euroFehler(felder.verlustvortrag),
    kuerzungen: euroFehler(felder.kuerzungen),
    gewstBescheid: euroFehler(felder.gewstBescheid ?? ""),
  };
}

interface Angaben {
  hebesatz: number;
  verlustvortrag: number;
  kuerzungen: number;
  gewstBescheid: number | null;
  /** Nur im Einzelunternehmen (#3638); die GbR braucht den Messbetrag aus ihrer eigenen Rechnung für die Anteile */
  messbetragBescheid?: number | null;
}

/** Gleicher Betrag wie gespeichert? Ungültiges gilt als geändert, leer ist `leer` */
const wieGespeichert = (text: string, gespeichert: number | null, leer: number | null) => (text.trim() ? (parseEuro(text) ?? -1) : leer) === gespeichert;

type Texte = Record<"hebesatz" | "verlustvortrag" | "kuerzungen" | "gewstBescheid" | "messbetragBescheid", string>;

/** Gespeicherte oder vorgeschlagene Angaben als Text der Felder; eine 0 ohne Bescheid bleibt leer */
const alsText = (a: Angaben | null): Texte => ({
  hebesatz: a ? String(a.hebesatz) : "",
  verlustvortrag: euroInput(a?.verlustvortrag || undefined),
  kuerzungen: euroInput(a?.kuerzungen || undefined),
  gewstBescheid: euroInput(a?.gewstBescheid ?? undefined),
  messbetragBescheid: euroInput(a?.messbetragBescheid ?? undefined),
});

/** Wert laut Bescheid, leer ohne Bescheid */
const lautBescheid = (text: string) => (text.trim() === "" ? null : betrag(text));

const unveraendert = (texte: Texte, a: Angaben) =>
  parseWholePercent(texte.hebesatz) === a.hebesatz &&
  wieGespeichert(texte.verlustvortrag, a.verlustvortrag, 0) &&
  wieGespeichert(texte.kuerzungen, a.kuerzungen, 0) &&
  wieGespeichert(texte.gewstBescheid, a.gewstBescheid, null) &&
  wieGespeichert(texte.messbetragBescheid, a.messbetragBescheid ?? null, null);

/**
 * Angaben zur Gewerbesteuer als Formular, gemeinsam für die GbR (#2542) und das Einzelunternehmen (#3638): `mitMessbetrag` fragt
 * auch nach dem Messbetrag laut Bescheid, `ohneBescheid` sagt, was ohne Bescheid gilt.
 */
export function useGewstAngaben(
  year: number,
  daten: { angaben: Angaben | null; gespeichert: boolean },
  { speichern, mitMessbetrag = false, ohneBescheid }: { speichern: (angaben: Angaben) => Promise<unknown>; mitMessbetrag?: boolean; ohneBescheid: string },
) {
  const router = useRouter();
  const { busy, notice, run } = useAction();
  const [texte, setTexte] = useState(() => alsText(daten.angaben));
  const { form, error, check } = useSubmitCheck(
    { ...gewstFehler(year, texte), messbetragBescheid: euroFehler(texte.messbetragBescheid) },
    { feldregeln: true },
  );

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!check()) return;
    const angaben = {
      hebesatz: parseWholePercent(texte.hebesatz) ?? 0,
      verlustvortrag: betrag(texte.verlustvortrag),
      kuerzungen: betrag(texte.kuerzungen),
      gewstBescheid: lautBescheid(texte.gewstBescheid),
      ...(mitMessbetrag ? { messbetragBescheid: lautBescheid(texte.messbetragBescheid) } : {}),
    };
    void run(async () => {
      await speichern(angaben);
      await router.invalidate();
    }, "Angaben gespeichert.");
  }

  // Der Versand muss sich auf die Zahlen beziehen, die im Formular stehen. Auch ungültige Eingaben
  // dürfen nicht unbemerkt auf den zuletzt gespeicherten Wert zurückfallen.
  const ungespeichert = busy || Boolean(daten.angaben && !unveraendert(texte, daten.angaben));
  const eingabe = (
    <form ref={form} className="stack" noValidate onSubmit={submit} aria-label="Angaben zur Gewerbesteuer" style={{ maxWidth: 520, gap: 12 }}>
      {daten.angaben && !daten.gespeichert && (
        <p className="small muted" style={{ margin: 0 }}>
          Vorschlag aus {year - 1}; damit rechnet die Seite, bis du Angaben für {year} speicherst.
        </p>
      )}
      <GewstFelder
        year={year}
        texte={texte}
        aendern={(feld, text) => setTexte((alt) => ({ ...alt, [feld]: text }))}
        error={error}
        mitMessbetrag={mitMessbetrag}
        ohneBescheid={ohneBescheid}
      />
      <div className="actions">
        <button type="submit" className="btn" disabled={busy}>
          Angaben speichern
        </button>
      </div>
      <NoticeBanner notice={notice} />
    </form>
  );
  return { eingabe, ungespeichert };
}

function GewstFelder({
  year,
  texte,
  aendern,
  error,
  mitMessbetrag,
  ohneBescheid,
}: {
  year: number;
  texte: Texte;
  aendern: (feld: keyof Texte, text: string) => void;
  error: (feld: keyof Texte) => string | null | undefined;
  mitMessbetrag: boolean;
  ohneBescheid: string;
}) {
  const eingabe = (feld: keyof Texte) => ({ value: texte[feld], onChange: (e: ChangeEvent<HTMLInputElement>) => aendern(feld, e.target.value) });
  return (
    <>
      <Field label="Hebesatz der Gemeinde (%)" hint={`In ganzen Prozent, ${year} mindestens ${mindestHebesatz(year)} %.`} error={error("hebesatz")}>
        {(control) => <input {...control} inputMode="numeric" {...eingabe("hebesatz")} required />}
      </Field>
      <Field label={<>Gewerbeverlust zum 31.12.{year - 1}</>} hint="Laut Bescheid über den vortragsfähigen Gewerbeverlust." error={error("verlustvortrag")}>
        {(control) => <input {...control} inputMode="decimal" {...eingabe("verlustvortrag")} placeholder="0,00" />}
      </Field>
      <Field label="Kürzungen nach § 9 GewStG" hint={kuerzungenHinweis(year)} error={error("kuerzungen")}>
        {(control) => <input {...control} inputMode="decimal" {...eingabe("kuerzungen")} placeholder="0,00" />}
      </Field>
      {mitMessbetrag && (
        <Field
          label="Steuermessbetrag laut Bescheid"
          hint={`Aus dem Gewerbesteuermessbescheid des Finanzamts. Leer, solange keiner da ist: ${ohneBescheid}`}
          error={error("messbetragBescheid")}
        >
          {(control) => <input {...control} inputMode="decimal" {...eingabe("messbetragBescheid")} />}
        </Field>
      )}
      <Field
        label="Tatsächlich zu zahlende Gewerbesteuer laut Bescheid"
        hint={`Aus dem Gewerbesteuerbescheid der Gemeinde. Leer, solange keiner da ist: ${ohneBescheid}`}
        error={error("gewstBescheid")}
      >
        {(control) => <input {...control} inputMode="decimal" {...eingabe("gewstBescheid")} />}
      </Field>
    </>
  );
}
