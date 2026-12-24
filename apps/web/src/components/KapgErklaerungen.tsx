import { formatEuro } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { elsterNotice, filingState } from "../lib/elster.ts";
import { useAction } from "../lib/use-action.ts";
import { type getAnnualReturns, submitKapgReturn } from "../server/functions/annual.ts";
import { ElsterSubmit } from "./ElsterSubmit.tsx";
import { ERST_KLAEREN, UebermittlungKlaeren } from "./UebermittlungKlaeren.tsx";
import { VermerkAbschnitt } from "./jahreserklaerung/AbgabeVermerken.tsx";
import { TaxReturnCard } from "./jahreserklaerung/TaxReturnCard.tsx";
import { Row } from "./jahreserklaerung/Row.tsx";
import { cardIssues, sperrgrund } from "./jahreserklaerung/TaxReturnIssues.tsx";
import { ScrollTable } from "./ScrollTable.tsx";
import { useElsterAuftrag } from "../lib/use-elster-auftrag.ts";

/*
 * GmbH und UG auf der Seite Jahreserklärung: Körperschaftsteuer- und Gewerbesteuererklärung mit den Werten aus der
 * Steuerberechnung des Jahresabschlusses, dazu die Angaben, die nur die Erklärung braucht (Anteilseigner, Verträge).
 */

type Data = Awaited<ReturnType<typeof getAnnualReturns>>;

const ganzeEuro = (euros: number) => formatEuro(euros * 100);

/**
 * Abgabe einer Erklärung: Senden über ERiC und, solange nichts übermittelt ist, „Schon anders abgegeben?“ für die
 * Abgabe durch die Steuerberatung (#2174). Ist sie vermerkt, fehlt das Senden; ohne eigene Hersteller-ID steht der Vermerk
 * vorn wie bei der Umsatzsteuer (#2114).
 */
function Senden({ form, data, blocked, sent }: { form: "kst" | "gewst"; data: Data; blocked: boolean; sent: boolean }) {
  const kapg = data.kapg!;
  const vermerkt = kapg[form].submitted;
  const senden = !vermerkt && <SendenKarte form={form} data={data} blocked={blocked} sent={sent} />;
  const ohneSenden = !data.herstellerIdConfigured;
  return (
    <>
      <UebermittlungKlaeren unklar={data.unklar[form]} />
      {!ohneSenden && senden}
      {!sent && !data.unklar[form] && (
        <VermerkAbschnitt
          art={form}
          year={data.year}
          berechnet={0}
          vermerkt={vermerkt}
          gesperrt={kapg.closed ? null : `Vermerken geht erst, wenn ${data.year} abgeschlossen ist.`}
        />
      )}
      {ohneSenden && senden}
    </>
  );
}

function SendenKarte({ form, data, blocked, sent }: { form: "kst" | "gewst"; data: Data; blocked: boolean; sent: boolean }) {
  const router = useRouter();
  const submit = useServerFn(submitKapgReturn);
  const abwarten = useElsterAuftrag();
  const { busy, notice, setNotice, run } = useAction();
  const name = form === "kst" ? "Körperschaftsteuererklärung" : "Gewerbesteuererklärung";
  const kapg = data.kapg!;
  const berichtigung = kapg[form].sent?.iabBerichtigung ?? false;
  return (
    <ElsterSubmit
      setup={data}
      title={berichtigung ? `${name} berichtigen` : `${name} übermitteln`}
      ready={!blocked}
      sperrgrund={kapg[form].issues.some((i) => i.laufend) ? "Senden geht erst nach Ablauf des Jahres." : sperrgrund(kapg[form].issues)}
      busy={busy}
      notice={notice}
      lockedHint={
        data.unklar[form]
          ? ERST_KLAEREN
          : sent && !berichtigung
            ? "Schon übermittelt. Eine Berichtigung geht über das ELSTER-Portal."
            : kapg.closed
              ? undefined
              : `Echt senden erst, wenn ${data.year} abgeschlossen ist.`
      }
      bestaetigung={{
        titel: berichtigung ? `Berichtigung für ${data.year} verbindlich senden?` : `${name} ${data.year} verbindlich senden?`,
        text: `Die ${name} ${data.year} geht verbindlich an das Finanzamt.`,
        fakten: [
          { label: "Steuerart", value: name },
          { label: "Zeitraum", value: String(data.year) },
        ],
      }}
      footer="„Nur prüfen“ lässt ERiC die Erklärung gegen die Vorgaben des Jahres prüfen, ohne zu senden. Die PIN wird nicht gespeichert."
      onSubmit={(kind, pin) =>
        run(async () => {
          const result = await abwarten(submit({ data: { form, year: data.year, kind, pin, berichtigung } }));
          setNotice(elsterNotice(kind, result, "Übermittelt."));
          await router.invalidate();
        })
      }
    />
  );
}

export function KstSection({ data }: { data: Data }) {
  const k = data.kapg!.kst;
  const w = k.werte;
  const blocked = k.issues.some((i) => i.tone === "fehler");
  return (
    <TaxReturnCard
      id="kst"
      name="Körperschaftsteuererklärung"
      title="Körperschaftsteuer"
      state={filingState(k)}
      issues={cardIssues(k.issues)}
      result={w ? { label: "Berechnet", value: ganzeEuro(w.kst) } : null}
      figures={
        <>
          {w && (
            <ScrollTable className="report-table">
              <tbody>
                <Row label="Einkünfte aus Gewerbebetrieb (Anlage GK, Zeile 300)" value={ganzeEuro(w.einkuenfte)} />
                {w.verlustabzug.sockel + w.verlustabzug.quote > 0 && (
                  <Row label="Verlustabzug (Anlage Verluste)" value={`−${ganzeEuro(w.verlustabzug.sockel + w.verlustabzug.quote)}`} />
                )}
                <Row label="Zu versteuerndes Einkommen" value={ganzeEuro(w.zvE)} total />
                <Row label="Körperschaftsteuer 15 %" value={ganzeEuro(w.kst)} total />
                {w.verlust && <Row label={`Verbleibender Verlustvortrag zum 31.12.${data.year}`} value={ganzeEuro(w.verlust.ende)} />}
              </tbody>
            </ScrollTable>
          )}
          <p className="small muted">
            Mit Anlage GK, ZVE, WA, KSt 1 F und, wenn es Verluste gibt, Anlage Verluste; in vollen Euro. Den Solidaritätszuschlag setzt das Finanzamt fest.
          </p>
        </>
      }
      submission={<Senden form="kst" data={data} blocked={blocked} sent={k.sent !== null} />}
    />
  );
}

export function GewstSection({ data }: { data: Data }) {
  const g = data.kapg!.gewst;
  const w = g.werte;
  const blocked = g.issues.some((i) => i.tone === "fehler");
  return (
    <TaxReturnCard
      id="gewst"
      name="Gewerbesteuererklärung"
      title="Gewerbesteuer"
      state={filingState(g)}
      issues={cardIssues(g.issues)}
      result={w ? { label: "Berechnet", value: formatEuro(w.gewst) } : null}
      figures={
        <>
          {w && (
            <ScrollTable className="report-table">
              <tbody>
                <Row label="Gewinn aus Gewerbebetrieb (Zeile 39)" value={formatEuro(w.gewinn)} />
                <Row label="Gewerbeertrag (berechnet)" value={formatEuro(w.gewerbeertrag)} />
                <Row label="Steuermessbetrag (berechnet)" value={formatEuro(w.messbetrag)} />
                <Row label="Gewerbesteuer (berechnet)" value={formatEuro(w.gewst)} total />
              </tbody>
            </ScrollTable>
          )}
          <p className="small muted">
            Gesendet werden Gewinn, Hinzurechnungen nach § 8 Nr. 1 GewStG in voller Höhe und der Gewerbeverlust des Vorjahres; Messbetrag und Steuer setzen
            Finanzamt und Gemeinde fest.
          </p>
        </>
      }
      submission={<Senden form="gewst" data={data} blocked={blocked} sent={g.sent !== null} />}
    />
  );
}

export { KapgAngaben } from "./KapgAngaben.tsx";
