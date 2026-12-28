import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Fragment, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { meldungMitFokus } from "../lib/fokus-woanders.ts";
import { useAction } from "../lib/use-action.ts";
import { useBereichAktiv } from "../lib/use-bereich.ts";
import { freeCost, rechargeStand, rechargeTitle } from "../lib/weiterberechnung.ts";
import type { getDocumentDetail } from "../server/functions/documents.ts";
import { removeRecharge } from "../server/functions/weiterberechnung.ts";
import { BelegWeiterberechnenFormular } from "./BelegWeiterberechnenFormular.tsx";
import { menuId, RechnungsLink, type Weiterberechnung, WeiterberechnungZeile, type Zeile } from "./BelegWeiterberechnungZeile.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { Icon } from "./Icon.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { WeiterberechnungenAbrechnen } from "./WeiterberechnungenAbrechnen.tsx";

type Detail = Awaited<ReturnType<typeof getDocumentDetail>>;

/** Klick auf „An Kunden weiterberechnen“ im Menü `⋯` des Belegs: Die Karte öffnet dann ihr Formular. Gilt nur für diesen Beleg */
export function useWeiterberechnen(belegId: string) {
  const [stand, setStand] = useState({ belegId, klick: 0 });
  const schreiben = useBereichAktiv("rechnungserstellung");
  // Weitergeblättert: Zurück an diesem Beleg soll das Formular nicht von selbst wieder offen stehen
  if (stand.belegId !== belegId) setStand({ belegId, klick: 0 });
  return {
    /** 0 = nicht angefordert; jeder weitere Klick führt zurück ins Formular */
    klick: stand.belegId === belegId ? stand.klick : 0,
    /** null, wenn „Rechnungen schreiben“ ausgeschaltet ist: Dann gäbe es nichts abzurechnen */
    oeffnen: schreiben ? () => setStand(({ klick }) => ({ belegId, klick: klick + 1 })) : null,
  };
}

/**
 * Weiterberechnung am gebuchten Beleg (#1519): Teile seines Aufwands an Kunden, offen oder schon abgerechnet. Ohne eine
 * steht die Karte nicht da; „An Kunden weiterberechnen“ im Menü `⋯` öffnet sie samt Formular (`klick`). An der Buchung des
 * Belegs ändert sie nichts.
 */
export function BelegWeiterberechnung({ data, inhaber, klick }: { data: Detail; inhaber: boolean; klick: number }) {
  const { document: doc, positionen, weiterberechnung } = data;
  const noetig = klick > 0 || Boolean(weiterberechnung && (weiterberechnung.recharges.length > 0 || weiterberechnung.fromReplaced.length > 0));
  // Einmal zu sehen, bleibt die Karte bis zum nächsten Beleg: Mit der letzten entfernten Zeile gingen sonst auch Meldung und Fokus verloren
  const [gezeigt, setGezeigt] = useState(noetig ? doc.id : null);
  const zeigen = noetig || gezeigt === doc.id ? doc.id : null;
  if (zeigen !== gezeigt) setGezeigt(zeigen);
  if (!weiterberechnung || !zeigen) return null;
  return (
    <WeiterberechnungKarte
      key={doc.id}
      documentId={doc.id}
      daten={weiterberechnung}
      storniert={data.cancellation !== null}
      inhaber={inhaber}
      klick={klick}
      vorschlag={positionen.length === 1 ? (positionen[0]?.description ?? "") : ""}
    />
  );
}

/** Welches Formular der Karte offen ist: „neu“ oder die id der Zeile, die es ändert. Ein Klick im Menü des Belegs öffnet „neu“ */
function useFormular(klick: number, frei: number, { cost, recharges }: Weiterberechnung) {
  const karte = useRef<HTMLElement>(null);
  const [offen, setOffen] = useState<string | null>(klick > 0 && frei > 0 ? "neu" : null);
  const [bedient, setBedient] = useState(klick);
  if (bedient !== klick) {
    setBedient(klick);
    // Ein offenes Formular behält seine Eingaben
    if (offen === null && frei > 0) setOffen("neu");
  }
  useEffect(() => {
    if (klick > 0) karte.current?.querySelector<HTMLElement>("form input")?.focus();
  }, [klick]);
  // Nach dem Storno des Belegs oder ohne die Zeile (in einem anderen Tab entfernt oder abgerechnet) gilt es nicht mehr
  const gilt = cost !== null && (offen === "neu" || recharges.some((r) => r.id === offen && !r.invoiceId));
  return { karte, offen: gilt ? offen : null, setOffen };
}

function WeiterberechnungKarte({
  documentId,
  daten,
  storniert,
  inhaber,
  klick,
  vorschlag,
}: {
  documentId: string;
  daten: Weiterberechnung;
  storniert: boolean;
  inhaber: boolean;
  klick: number;
  /** Bezeichnung für das leere Formular: die Beschreibung der einzigen Position des Belegs */
  vorschlag: string;
}) {
  const router = useRouter();
  const { notice, setNotice, busy, run } = useAction();
  const entfernen = useServerFn(removeRecharge);
  const schreiben = useBereichAktiv("rechnungserstellung");
  const { cost, recharges, fromReplaced } = daten;
  const frei = cost === null ? 0 : freeCost(cost, recharges);
  const { karte, offen, setOffen } = useFormular(klick, frei, daten);
  const [loeschen, setLoeschen] = useState<Zeile | null>(null);
  const [abrechnen, setAbrechnen] = useState<Zeile | null>(null);
  const hinzufuegen = useRef<HTMLButtonElement>(null);

  const oeffnen = (formular: string) => {
    setNotice(null);
    setOffen(formular);
  };
  const formular = (zeile: Zeile | null) => (
    <BelegWeiterberechnenFormular
      documentId={documentId}
      zeile={zeile}
      weitere={recharges.length > 0}
      frei={frei + (zeile?.costCents ?? 0)}
      vorschlag={vorschlag}
      fertig={async () => {
        await router.invalidate({ sync: true });
        setOffen(null);
        setNotice(meldungMitFokus(zeile ? "Weiterberechnung gespeichert." : "Weiterberechnung angelegt.", karte.current));
      }}
      abbrechen={() => {
        flushSync(() => setOffen(null));
        const ziel = zeile ? document.getElementById(menuId(zeile)) : hinzufuegen.current;
        ziel?.focus();
      }}
    />
  );
  return (
    <section ref={karte} className="card stack" aria-labelledby="weiterberechnung-titel">
      <div className="stack" style={{ gap: 4 }}>
        <h2 id="weiterberechnung-titel">Weiterberechnung an Kunden</h2>
        <p className="small muted" style={{ margin: 0 }}>
          {storniert
            ? "Der Beleg ist storniert: Offenes entfällt, Abgerechnetes bleibt auf der Rechnung."
            : cost === null
              ? "Dieser Beleg hat keinen Aufwand, der sich weiterberechnen lässt."
              : `${rechargeStand(cost, recharges)}.`}
        </p>
      </div>
      {fromReplaced.length > 0 && <SchonAbgerechnet zeilen={fromReplaced} inhaber={inhaber} />}
      {recharges.length > 0 && (
        <div>
          {recharges.map((zeile) =>
            offen === zeile.id ? (
              <div key={zeile.id} className="history-row" style={{ display: "block", paddingBlock: 12 }}>
                {formular(zeile)}
              </div>
            ) : (
              <WeiterberechnungZeile
                key={zeile.id}
                zeile={zeile}
                entfallen={storniert}
                inhaber={inhaber}
                schreiben={schreiben}
                gesperrt={busy}
                formularOffen={offen !== null}
                aendern={() => oeffnen(zeile.id)}
                loeschen={() => setLoeschen(zeile)}
                abrechnen={() => setAbrechnen(zeile)}
              />
            ),
          )}
        </div>
      )}
      <NoticeBanner notice={notice} />
      {inhaber && offen === "neu" && formular(null)}
      {inhaber && schreiben && offen === null && frei > 0 && (
        <div className="actions">
          <button ref={hinzufuegen} type="button" className="btn" onClick={() => oeffnen("neu")}>
            {recharges.length === 0 ? "An Kunden weiterberechnen" : "Weiteren Teil weiterberechnen"}
          </button>
        </div>
      )}
      <EntfernenFrage
        zeile={loeschen}
        onClose={() => setLoeschen(null)}
        onConfirm={(zeile) =>
          void run(async () => {
            await entfernen({ data: { id: zeile.id } });
            await router.invalidate({ sync: true });
          }).then((ok) => ok && setNotice(meldungMitFokus("Weiterberechnung entfernt.", karte.current)))
        }
      />
      {abrechnen && <WeiterberechnungenAbrechnen contact={{ id: abrechnen.contactId, name: abrechnen.contactName }} onClose={() => setAbrechnen(null)} />}
    </section>
  );
}

/** Hinweis am neu erfassten Beleg: Was aus dem stornierten schon auf einer Rechnung steht, soll niemand doppelt anlegen */
function SchonAbgerechnet({ zeilen, inhaber }: { zeilen: Zeile[]; inhaber: boolean }) {
  return (
    <div className="banner banner-info" role="status">
      <Icon name="info" />
      <span>
        Aus einem stornierten Beleg, den dieser ersetzt, steht schon auf einer Rechnung:{" "}
        {zeilen.map((zeile, i) => (
          <Fragment key={zeile.id}>
            {i > 0 && ", "}
            {rechargeTitle(zeile)} an {zeile.contactName} (<RechnungsLink zeile={zeile} inhaber={inhaber} />)
          </Fragment>
        ))}
        . Leg es hier nicht noch einmal an.
      </span>
    </div>
  );
}

function EntfernenFrage({ zeile, onConfirm, onClose }: { zeile: Zeile | null; onConfirm: (zeile: Zeile) => void; onClose: () => void }) {
  return (
    <ConfirmDialog
      open={zeile !== null}
      title="Weiterberechnung entfernen?"
      confirmLabel="Entfernen"
      danger
      onConfirm={() => zeile && onConfirm(zeile)}
      onClose={onClose}
    >
      <p>{zeile && `${rechargeTitle(zeile)} an ${zeile.contactName}`}. Der Kostenanteil ist danach wieder frei; der Beleg bleibt gebucht.</p>
    </ConfirmDialog>
  );
}
