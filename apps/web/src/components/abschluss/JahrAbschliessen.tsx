import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useId, useState } from "react";
import { formatDateTime } from "../../lib/format.ts";
import { ABSCHLUSS_NICHT_BESTAETIGT, sperrendePunkte, type Punkt } from "../../lib/jahresabschluss.ts";
import { afaBuchenTexte, type AbschlussAfaStand } from "../../lib/offene-afa.ts";
import { useAction } from "../../lib/use-action.ts";
import { closeYearFn } from "../../server/functions/abschluss.ts";
import { AfaFolgen, gebuchtText } from "../AfaBuchen.tsx";
import { ConfirmDialog } from "../ConfirmDialog.tsx";
import { NoticeBanner } from "../NoticeBanner.tsx";

/** Was die Karte vom Jahresabschluss liest (getJahresabschluss) */
interface AbschliessenDaten {
  year: number;
  kapitalgesellschaft: boolean;
  status: { closedAt: Date; entries: number; intact: boolean } | null;
  issues: readonly Punkt[];
  afaBuchen: AbschlussAfaStand | null;
}

const ENDGUELTIG = "Danach nimmt das Jahr keine Buchung mehr an, auch keine Korrektur; das lässt sich nicht rückgängig machen.";

/** Schließt das Jahr ab. Fehlt nur noch die AfA und hängen keine Steuern an ihr, bucht der Abschluss sie mit (#3545) */
export function JahrAbschliessen({ data, jahrName }: { data: AbschliessenDaten; jahrName: string }) {
  const router = useRouter();
  const close = useServerFn(closeYearFn);
  const { busy, notice, run } = useAction();
  const [confirming, setConfirming] = useState(false);
  const folgenId = useId();
  const afa = data.afaBuchen?.mitAbschluss ? data.afaBuchen : null;
  const texte = afa && afaBuchenTexte(afa);
  const bestaetigt = afa && { anlagen: afa.anlagen, summe: afa.summe, restbuchwert: afa.restbuchwert, fahrzeuge: afa.fahrzeuge.length };
  const abgeschlossen = `Das Jahr ${jahrName} ist abgeschlossen.`;
  const abschliessen = () =>
    void run(
      async () => {
        await close({ data: { year: data.year, ...(bestaetigt && { afa: bestaetigt }) } });
        await router.invalidate();
      },
      bestaetigt ? `${gebuchtText({ booked: bestaetigt.anlagen, vehicles: bestaetigt.fahrzeuge }, data.year)} ${abgeschlossen}` : abgeschlossen,
    );
  return (
    <section className="card" aria-labelledby="close-heading">
      <h2 id="close-heading" style={{ marginTop: 0 }}>
        Jahr abschließen
      </h2>
      {data.status ? (
        <p style={{ margin: 0 }}>
          Abgeschlossen am {formatDateTime(data.status.closedAt)} mit {data.status.entries} Buchungen.{" "}
          {data.status.intact ? "Die Buchungen sind seitdem unverändert." : <strong>{ABSCHLUSS_NICHT_BESTAETIGT} Prüfe das Änderungsprotokoll.</strong>}
        </p>
      ) : (
        <>
          <p id={folgenId} className="small muted" style={{ marginTop: 0, maxWidth: 760 }}>
            {ENDGUELTIG} Haben hält Zahl und Prüfwert der Buchungen fest und zeigt hier, ob sie unverändert sind. Schließe erst ab, wenn die Steuerberatung den
            Abschluss freigegeben hat.{texte && ` Haben bucht dabei auch die fehlende ${texte.was} ${data.year}.`}
          </p>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || sperrendePunkte(data).length > 0}
            aria-describedby={folgenId}
            onClick={() => setConfirming(true)}
          >
            {jahrName} abschließen
          </button>
          <ConfirmDialog
            open={confirming}
            title={`Jahr ${jahrName} endgültig abschließen?`}
            confirmLabel={`${texte ? `${texte.was} buchen und ` : ""}${jahrName} abschließen`}
            danger
            acknowledge="Mir ist klar, dass das Jahr danach nicht mehr änderbar ist."
            {...(texte && { facts: texte.facts })}
            onConfirm={abschliessen}
            onClose={() => setConfirming(false)}
          >
            <p>{ENDGUELTIG}</p>
            {afa && texte && (
              <>
                <AfaFolgen stand={afa} person={!data.kapitalgesellschaft} zuDenAnlagen />
                <p>
                  Bilanz und GuV auf dieser Seite enthalten die {texte.was} noch nicht. Um sie vorher damit zu sehen, brich hier ab und buche unter „Offene
                  Punkte“.
                </p>
              </>
            )}
          </ConfirmDialog>
        </>
      )}
      <NoticeBanner notice={notice} />
    </section>
  );
}
