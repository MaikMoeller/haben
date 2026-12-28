import { formatEuro } from "@haben/core";
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useId, useRef, useState } from "react";
import { errorMessage, formatDate } from "../lib/format.ts";
import { useAction } from "../lib/use-action.ts";
import { rechargeAmount, rechargeAmounts, rechargeSource, rechargeTitle } from "../lib/weiterberechnung.ts";
import { billRechargesFn, getOpenRecharges } from "../server/functions/weiterberechnung.ts";
import { FormDialog } from "./FormDialog.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { AlleWaehlen } from "./ServiceEntryList.tsx";

type Offene = Awaited<ReturnType<typeof getOpenRecharges>>;

/**
 * Offene Weiterberechnungen eines Kunden abrechnen (#1519), vom Beleg oder von der Kontaktseite aus: alle aus allen
 * Belegen, abwählbar. Daraus wird ein Rechnungsentwurf, der sich danach öffnet.
 */
export function WeiterberechnungenAbrechnen({ contact, onClose }: { contact: { id: string; name: string }; onClose: () => void }) {
  const navigate = useNavigate();
  const laden = useServerFn(getOpenRecharges);
  const abrechnen = useServerFn(billRechargesFn);
  const { busy, notice, setNotice, run } = useAction();
  const [offene, setOffene] = useState<Offene | null>(null);
  const [abgewaehlt, setAbgewaehlt] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    laden({ data: contact.id })
      .then(setOffene)
      .catch((error) => setNotice({ tone: "danger", text: errorMessage(error) }));
  }, [laden, contact.id, setNotice]);
  // Beim Öffnen gibt es noch kein Kästchen, der Fokus steht so lange auf „Abbrechen“
  const auswahl = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    if (offene) auswahl.current?.querySelector("input")?.focus();
  }, [offene]);
  const gewaehlt = (offene ?? []).filter((r) => !abgewaehlt.has(r.id));
  const umschalten = (id: string) =>
    setAbgewaehlt((bisher) => {
      const neu = new Set(bisher);
      if (!neu.delete(id)) neu.add(id);
      return neu;
    });
  const anlegen = () =>
    run(async () => {
      const { invoiceId } = await abrechnen({ data: { contactId: contact.id, rechargeIds: gewaehlt.map((r) => r.id) } });
      await navigate({ to: "/rechnungen/$id", params: { id: invoiceId } });
    });
  return (
    <FormDialog open title="Weiterberechnungen abrechnen" onClose={onClose} gesperrt={busy}>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void anlegen();
        }}
      >
        <p style={{ marginBottom: 0 }}>
          Aus den gewählten Weiterberechnungen an {contact.name} wird ein Rechnungsentwurf mit je einer Position. Gebucht wird erst, wenn du die Rechnung
          festschreibst.
        </p>
        {!offene && !notice && (
          <p className="small muted" role="status">
            Weiterberechnungen werden geladen …
          </p>
        )}
        {offene?.length === 0 && <p className="small muted">Es ist nichts mehr offen: Alles steht schon auf einer Rechnung oder ist entfernt.</p>}
        {offene && offene.length > 0 && (
          <>
            <fieldset ref={auswahl} className="fieldset-plain stack" disabled={busy} style={{ gap: 12 }}>
              <legend className="visually-hidden">Offene Weiterberechnungen</legend>
              {offene.length > 1 && (
                <AlleWaehlen
                  gewaehlt={gewaehlt.length}
                  gesamt={offene.length}
                  onChange={(alle) => setAbgewaehlt(new Set(alle ? [] : offene.map((r) => r.id)))}
                  was={["Weiterberechnung", "Weiterberechnungen", "Weiterberechnungen"]}
                />
              )}
              {offene.map((r) => (
                <OffeneZeile key={r.id} r={r} gewaehlt={!abgewaehlt.has(r.id)} umschalten={() => umschalten(r.id)} />
              ))}
            </fieldset>
            <p style={{ margin: 0 }} aria-live="polite">
              Zusammen <span className="amount">{formatEuro(rechargeAmounts(gewaehlt))}</span> netto
            </p>
          </>
        )}
        <NoticeBanner notice={notice} />
        <div className="actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Abbrechen
          </button>
          {offene?.length !== 0 && (
            <button type="submit" className="btn btn-primary" disabled={busy || gewaehlt.length === 0}>
              Rechnungsentwurf anlegen
            </button>
          )}
        </div>
      </form>
    </FormDialog>
  );
}

function OffeneZeile({ r, gewaehlt, umschalten }: { r: Offene[number]; gewaehlt: boolean; umschalten: () => void }) {
  const beleg = useId();
  return (
    <div className="checkbox-hinted">
      <label className="checkbox">
        <input type="checkbox" checked={gewaehlt} onChange={umschalten} aria-describedby={beleg} />
        <span style={{ overflowWrap: "anywhere" }}>
          {rechargeTitle(r)}, <span className="amount">{formatEuro(rechargeAmount(r))}</span>
        </span>
      </label>
      <span id={beleg} className="field-hint">
        Aus dem Beleg {rechargeSource(r)}
        {r.documentDate && ` vom ${formatDate(r.documentDate)}`}
      </span>
    </div>
  );
}
