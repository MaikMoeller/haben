import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { ElsterSubmit, HERSTELLER_ID_DOCS, sendeStand } from "../../../components/ElsterSubmit.tsx";
import { ERST_KLAEREN, UebermittlungKlaeren } from "../../../components/UebermittlungKlaeren.tsx";
import { FormDialog } from "../../../components/FormDialog.tsx";
import { VermerkAbschnitt } from "../../../components/jahreserklaerung/AbgabeVermerken.tsx";
import { JAHR_LAEUFT_ID } from "../../../components/jahreserklaerung/TaxYearStatus.tsx";
import { MeinElsterWerte } from "../../../components/MeinElsterWerte.tsx";
import { elsterNotice, filingState, jahresergebnisFakt } from "../../../lib/elster.ts";
import { useAction } from "../../../lib/use-action.ts";
import { getMeinElsterWerte, submitAnnualReturn } from "../../../server/functions/annual.ts";
import type { Data } from "../../../components/jahreserklaerung/typen.ts";
import { useElsterAuftrag } from "../../../lib/use-elster-auftrag.ts";

export type Form = "ust" | "euer";

export const FORM_LABEL = {
  ust: "Umsatzsteuererklärung",
  euer: "Anlage EÜR",
  // Nur noch für den Verlauf: Übermittlungen der Einkommensteuer aus früheren Versionen bleiben lesbar (#2739)
  est: "Einkommensteuererklärung",
  kst: "Körperschaftsteuererklärung",
  gewst: "Gewerbesteuererklärung",
} as const;

export function SubmitPanel({
  form,
  data,
  betrieb,
  sperrgrund,
  sent,
  submitted,
}: {
  form: Form;
  data: Data;
  /** Anlage EÜR mit eingeschalteten Betrieben: der Betrieb, dessen Abgabe das Feld zeigt (#484) */
  betrieb?: { id: string; name: string } | undefined;
  /** Was die Abgabe sperrt; null, wenn nichts sperrt */
  sperrgrund: string | null;
  sent: boolean;
  submitted: Data["ust"]["submitted"];
}) {
  const router = useRouter();
  const submit = useServerFn(submitAnnualReturn);
  const abwarten = useElsterAuftrag();
  const loadWerte = useServerFn(getMeinElsterWerte);
  const { busy, notice, setNotice, run } = useAction();
  const [ericOffen, setEricOffen] = useState(false);
  const [vermerkOffen, setVermerkOffen] = useState(false);
  const blocked = Boolean(sperrgrund) || data.laufend;
  // Mit Betrieben trägt `data.euer` die Werte des gewählten Betriebs (EuerJeBetrieb)
  const berechnet = form === "ust" ? data.ust.abschluss : data.euer.gewinn;
  // Die Zahl der Tabelle: mit Vermerk der erklärte Betrag (der Dialog fehlt dann ohnehin)
  const ergebnis = jahresergebnisFakt(form, form === "ust" ? data.ust.anzeige.abschluss : data.euer.gewinn);
  // Die Anlage EÜR einer GbR gehört zu ihrer Feststellungserklärung; Haben sendet sie nicht und füllt sie nicht vor (#639)
  const uebertragbar = form !== "euer" || data.rechtsform !== "gbr";

  // Ohne eigene Hersteller-ID ist Mein ELSTER der Weg, der geht: er ist der Knopf, Senden und Vermerken stehen hinter seinem Pfeil (#2114)
  const ohneSenden = !data.herstellerIdConfigured;
  // Bis zur Klärung führt kein Weg zu einer zweiten Abgabe, auch nicht Mein ELSTER oder der Vermerk (#2941)
  const unklar = data.unklar[form];
  const zuMeinElster = uebertragbar && ohneSenden && !sent && !submitted && !unklar;
  const berichtigung = form === "euer" && sent && data.euer.iabBerichtigung;
  // Mit Betrieben erledigt der Vermerk die Frist erst, wenn kein anderer Betrieb des Jahres offen ist
  const weitereOffen = data.euer.betriebe?.filter((b) => b.betrieb.id !== betrieb?.id && !filingState(b).done).length;
  const bezeichnung = betrieb ? `${FORM_LABEL[form]} „${betrieb.name}“` : FORM_LABEL[form];
  const senden = uebertragbar && !submitted && (
    <ElsterSubmit
      setup={data}
      title={berichtigung ? `${bezeichnung} berichtigen` : `${bezeichnung} übermitteln`}
      className="card"
      onAbbrechen={zuMeinElster ? () => setEricOffen(false) : undefined}
      ready={!blocked}
      sperrgrund={data.laufend ? "Senden geht erst nach Ablauf des Jahres." : sperrgrund}
      busy={busy}
      notice={notice}
      lockedHint={unklar ? ERST_KLAEREN : sent && !berichtigung ? "Schon übermittelt. Eine Berichtigung geht über das ELSTER-Portal." : undefined}
      bestaetigung={{
        titel: berichtigung ? `Berichtigte ${bezeichnung} ${data.year} verbindlich senden?` : `${bezeichnung} ${data.year} verbindlich senden?`,
        text: `Die ${bezeichnung} ${data.year} geht verbindlich an das Finanzamt.`,
        fakten: [{ label: form === "euer" ? "Meldung" : "Steuerart", value: bezeichnung }, { label: "Zeitraum", value: String(data.year) }, ergebnis],
      }}
      footer="Erst mit „Nur prüfen“ oder einer Testübermittlung prüft ERiC die Daten gegen die Vorgaben des Jahres. Die PIN wird nicht gespeichert."
      onSubmit={(kind, pin) =>
        run(async () => {
          const result = await abwarten(submit({ data: { form, year: data.year, kind, pin, berichtigung, betriebId: betrieb?.id } }));
          setNotice(elsterNotice(kind, result, "Übermittelt."));
          await router.invalidate();
        })
      }
    />
  );

  return (
    <>
      <UebermittlungKlaeren unklar={unklar} />
      {zuMeinElster && (
        <MeinElsterWerte
          load={() => loadWerte({ data: { form, year: data.year, betriebId: betrieb?.id } })}
          label={`${bezeichnung} ${data.year}`}
          sperrgrund={sperrgrund}
          gesperrtDurch={data.laufend ? JAHR_LAEUFT_ID : undefined}
          menu={[
            // Mit ERiC, aber ohne Hersteller-ID nimmt ERiC nicht einmal eine Prüfung an (`sendeStand`)
            sendeStand(data) === "ohne-hersteller-id"
              ? { key: "hersteller-id", label: "Hersteller-ID für ERiC beantragen", href: HERSTELLER_ID_DOCS }
              : { key: "eric", label: "Über ERiC senden", onSelect: () => setEricOffen(true) },
            {
              key: "vermerken",
              label: "Abgabe außerhalb von Haben vermerken",
              disabled: data.laufend,
              hinweis: data.laufend ? "Erst nach Ablauf des Jahres" : undefined,
              onSelect: () => setVermerkOffen(true),
            },
          ]}
        />
      )}
      {zuMeinElster ? (
        <FormDialog open={ericOffen} title={`${bezeichnung} über ERiC senden`} onClose={() => setEricOffen(false)}>
          {senden}
        </FormDialog>
      ) : (
        senden
      )}
      {!zuMeinElster && !sent && !submitted && !unklar && (
        <button
          type="button"
          className="btn"
          onClick={() => setVermerkOffen(true)}
          disabled={data.laufend}
          aria-describedby={data.laufend ? JAHR_LAEUFT_ID : undefined}
        >
          Abgabe vermerken
        </button>
      )}
      <VermerkAbschnitt
        art={form}
        year={data.year}
        betrieb={betrieb && { ...betrieb, weitereOffen }}
        berechnet={berechnet}
        vermerkt={submitted}
        dialog={{ open: vermerkOffen, onOpen: setVermerkOffen }}
      />
    </>
  );
}
