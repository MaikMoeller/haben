import { formatEuro, planKostenartText, type Cents, type PlanDiff } from "@haben/core";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState } from "react";
import { formatDate } from "../lib/format.ts";
import { formatMonthLabel } from "../lib/month-picker.ts";
import { postenName } from "../lib/plan-posten.ts";
import { previewBwaPlanNeuVorbelegung, saveBwaPlanNeuVorbelegung } from "../server/functions/bwa-plan.ts";
import type { Plan, PlanNeuVorbelegung } from "../server/modules/auswertungen/index.ts";
import { ScrollBox } from "./ScrollTable.tsx";

interface Aktion {
  busy: boolean;
  ausfuehren: (arbeit: () => Promise<unknown>) => Promise<boolean>;
  speichern: (arbeit: () => Promise<unknown>, erfolg: string, art?: { ruhig: true }) => Promise<boolean>;
}

const ART = { neu: "Neu", geaendert: "Geändert", entfaellt: "Entfällt" } as const;
const betragText = (wert: Cents | null) => (wert === null ? "–" : formatEuro(wert));

function DiffTabelle({ diff }: { diff: PlanDiff }) {
  return (
    <ScrollBox label="Änderungen in der Neu-Vorbelegen-Vorschau">
      <table className="report-table">
        <caption className="visually-hidden">Änderungen in der Vorschau</caption>
        <thead>
          <tr>
            <th scope="col">Posten</th>
            <th scope="col">Art</th>
            <th scope="col">Monat</th>
            <th scope="col" className="num">
              Vorher
            </th>
            <th scope="col" className="num">
              Nachher
            </th>
          </tr>
        </thead>
        <tbody>
          {diff.zeilen.flatMap((zeile) => {
            const quelle = zeile.nachher ?? zeile.vorher!;
            const monate = zeile.monate.length > 0 ? zeile.monate : [{ monat: "–", vorher: null, nachher: null }];
            return monate.map((monat, i) => (
              <tr key={`${zeile.schluessel}-${monat.monat}-${i}`}>
                <th scope="row">
                  {postenName(quelle)} · {planKostenartText(quelle.kostenart)}
                </th>
                <td>
                  {ART[zeile.art]}
                  {zeile.monate.length === 0 && <div className="small muted">Name, Basis oder Ausnahme geändert</div>}
                </td>
                <td className="plan-diff-monat">{monat.monat === "–" ? "–" : formatMonthLabel(monat.monat.slice(0, 7))}</td>
                <td className="num">{betragText(monat.vorher)}</td>
                <td className="num">{betragText(monat.nachher)}</td>
              </tr>
            ));
          })}
        </tbody>
      </table>
    </ScrollBox>
  );
}

function Vorschau({ vorschau, busy, onClose, onSave }: { vorschau: PlanNeuVorbelegung; busy: boolean; onClose: () => void; onSave: () => void }) {
  const { diff } = vorschau;
  const geaendert = diff.basisGeaendert || diff.zeilen.length > 0;
  const titel = useRef<HTMLHeadingElement>(null);
  // Beim Erscheinen ankündigen (WCAG 2.2 SC 4.1.3): Der Fokus geht auf die Überschrift, statt die ganze Tabelle als Live-Region anzusagen.
  useEffect(() => {
    titel.current?.focus();
  }, []);
  return (
    <section className="card" aria-labelledby="plan-neu-vorschau-titel">
      <h2 id="plan-neu-vorschau-titel" ref={titel} tabIndex={-1}>
        Neu vorbelegen: Vorschau
      </h2>
      <p>
        <strong>Noch nicht gespeichert.</strong> Hand-Monate, Ausnahmen und Einzelentscheidungen bleiben erhalten. Erst „Neu vorbelegen speichern“ übernimmt
        genau diesen geprüften Stand.
      </p>
      {diff.basisGeaendert && (
        <div className="banner banner-info" role="note">
          Der Zeitraum der Buchungsgrundlagen hat sich geändert. Neu ist {formatDate(vorschau.plan.basis.von)} bis {formatDate(vorschau.plan.basis.bis)}.
        </div>
      )}
      {vorschau.andereGewinnermittlung && (
        <div className="banner banner-info" role="note">
          Im Zeitraum der Buchungen galt eine andere Gewinnermittlung.
        </div>
      )}
      {geaendert ? <DiffTabelle diff={diff} /> : <p>Die frisch gelesenen Quellen ergeben keine Änderung.</p>}
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          Vorschau schließen
        </button>
        <button type="button" className="btn btn-primary" disabled={busy || !geaendert} onClick={onSave}>
          Neu vorbelegen speichern
        </button>
      </div>
    </section>
  );
}

/** Quellenhinweis und zweistufiger Live-Ablauf; die Route rendert ihn ausschließlich für den Inhaber. */
export function PlanNeuVorbelegen({
  plan,
  planbar,
  quellenGeaendert,
  jahrName,
  aktion,
}: {
  plan: Plan;
  planbar: boolean;
  quellenGeaendert: boolean;
  jahrName: string;
  aktion: Aktion;
}) {
  const [stand, setStand] = useState<{ version: number; vorschau: PlanNeuVorbelegung } | null>(null);
  const [speichertEigene, setSpeichertEigene] = useState(false);
  const oeffner = useRef<HTMLButtonElement>(null);
  const fokusZumOeffner = useRef(false);
  const [ladenFn, speichernFn] = [useServerFn(previewBwaPlanNeuVorbelegung), useServerFn(saveBwaPlanNeuVorbelegung)];
  const vorschau = stand?.version === plan.version ? stand.vorschau : null;
  // Veraltet ist die Vorschau, sobald sich der Plan seit ihrem Laden geändert hat; das eigene Speichern räumt sie selbst ab.
  const veraltet = stand !== null && stand.version !== plan.version && !speichertEigene;
  // Schließt die Vorschau, geht der Fokus zurück auf den Knopf, der sie geöffnet hat (DESIGN.md, Gesperrte Knöpfe).
  useEffect(() => {
    if (stand === null && fokusZumOeffner.current) {
      fokusZumOeffner.current = false;
      oeffner.current?.focus();
    }
  }, [stand]);
  const laden = () => {
    setStand(null);
    void aktion.ausfuehren(async () => {
      const neu = await ladenFn({ data: { id: plan.id, jahr: plan.jahr, version: plan.version } });
      setStand({ version: plan.version, vorschau: neu });
    });
  };
  const schließen = () => {
    fokusZumOeffner.current = true;
    setStand(null);
  };
  const speichern = async () => {
    if (!vorschau) return;
    setSpeichertEigene(true);
    const ok = await aktion.speichern(
      () => speichernFn({ data: { id: plan.id, jahr: plan.jahr, version: plan.version, vorschau: vorschau.plan } }),
      `Plan ${jahrName} neu vorbelegt.`,
      { ruhig: true },
    );
    if (ok) {
      fokusZumOeffner.current = true;
      setStand(null);
    }
    setSpeichertEigene(false);
  };
  return (
    <>
      {quellenGeaendert && (
        <div className="banner banner-warn" role="note">
          Quellen haben sich seit dem Anlegen geändert. Der gespeicherte Plan bleibt unverändert; eine neue Vorbelegung wird erst nach deiner Prüfung
          gespeichert.
        </div>
      )}
      {/* Die Versionswarnung erscheint in einer dauerhaft im DOM stehenden, ohne Warnung leeren Live-Region
          (DESIGN.md, Felder: announceHint mit aria-live="polite"); role="status" bleibt den Speichermeldungen vorbehalten. */}
      <div id="plan-neu-vorbelegen-version" aria-live="polite">
        {veraltet && (
          <div className="banner banner-warn" role="note">
            Der Plan hat sich seit der Vorschau geändert. Lade die Vorschau neu, bevor du speicherst.
          </div>
        )}
      </div>
      {planbar && !plan.zeitraumGeaendert && (
        <div className="actions">
          <button ref={oeffner} type="button" className="btn" disabled={aktion.busy} onClick={laden}>
            Neu vorbelegen
          </button>
        </div>
      )}
      {vorschau && <Vorschau vorschau={vorschau} busy={aktion.busy} onClose={schließen} onSave={() => void speichern()} />}
    </>
  );
}
