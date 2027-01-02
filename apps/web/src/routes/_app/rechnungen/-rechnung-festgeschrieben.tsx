import { belegartWorte, formatEuro, KORREKTUR_MIT_KAUTION, positionNumbers, kaeuferAnzeige } from "@haben/core";
import { useNavigate, useRouter, getRouteApi } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { RechnungVerrechnung } from "../../../components/RechnungVerrechnung.tsx";
import { focusOpenMail } from "../../../components/ScheduledMail.tsx";
import { zeigtZahlungskarte } from "../../../lib/invoice.ts";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { type Notice, useAction } from "../../../lib/use-action.ts";
import { useBereichAktiv } from "../../../lib/use-bereich.ts";
import { EMPFAENGER_FEHLT } from "../../../lib/sammelkontakt-hinweis.ts";
import type { CorrectionSelection } from "../../../server/modules/rechnungen/index.ts";
import { cancelFinalInvoice, correctFinalInvoice } from "../../../server/functions/invoices.ts";
import { ConfirmDialog } from "../../../components/ConfirmDialog.tsx";
import { KorrekturAktionen } from "../../../components/KorrekturAktionen.tsx";
import { RechnungVorschau } from "../../../components/RechnungVorschau.tsx";
import { Ausbuchungen, Payments, useAusbuchen } from "./-rechnung-zahlungen.tsx";
import { beimKunden, type Detail, naechsterSchritt } from "./-rechnung-daten.ts";
import { Korrekturen } from "./-rechnung-korrekturen.tsx";
import { RechnungKopf } from "./-rechnung-kopf.tsx";
import { RechnungAngaben } from "./-rechnung-angaben.tsx";
import { VersandKarte } from "./-rechnung-versand.tsx";
import { RechnungWeiteres } from "./-rechnung-weiteres.tsx";
import { Mahnverlauf } from "./-rechnung-mahnungen.tsx";
import { Ratenzahlung } from "./-rechnung-raten.tsx";
import { UebernahmeZuruecknehmen } from "./-uebernahme-zuruecknehmen.tsx";

const route = getRouteApi("/_app/rechnungen/$id");

type Versandart = "rechnung" | "mahnung" | "ratenzahlung";

export function FinalInvoice({ data }: { data: Detail }) {
  const { invoice, correctedBy } = data;
  // Die Steuerberatung sieht die Rechnung, ändert und versendet aber nichts
  const inhaber = route.useRouteContext().user.role === "inhaber";
  const mahnwesen = useBereichAktiv("mahnwesen");
  // Ohne Kasse im Menü auch kein Weg zur Barzahlung; gebuchte Barzahlungen bleiben in der Liste
  const kasse = useBereichAktiv("/kasse");
  const router = useRouter();
  const { busy, notice, setNotice, run } = useAction();
  const ausbuchen = useAusbuchen();
  /** Was gerade per E-Mail versendet wird: die Rechnung, eine Mahnung oder die Vereinbarung über Raten */
  const [mailing, setMailing] = useState<{ kind: Versandart; id: string } | null>(null);
  const [mailNotice, setMailNotice] = useState<Notice>(null);
  const startMail = (kind: Versandart, id: string) => {
    setMailNotice(null);
    setMailing({ kind, id });
  };
  const mailDone = async (message: string) => {
    // sync: erst der neue Stand, dann die Meldung; sonst rollt sie beim Neuladen wieder aus dem Bild
    await router.invalidate({ sync: true });
    setMailing(null);
    setMailNotice({ tone: "ok", text: message, fokus: true });
  };
  const cancelled = correctedBy.find((c) => c.kind === "storno" && c.status === "final");
  // Aufgehoben (#4612): Storno und Korrektur gehen nicht mehr, bis die Verrechnung aufgehoben ist
  const canAmend = inhaber && invoice.kind === "rechnung" && !cancelled && data.listStatus !== "aufgehoben" && !data.uebernahme?.zurueckgenommen;
  // Die Steuerberatung hat keinen nächsten Schritt: Sie sendet und mahnt nicht
  const schritt = inhaber
    ? naechsterSchritt({ listStatus: data.listStatus, beimKunden: beimKunden(data), mahnwesen: mahnwesen && !invoice.factoring && !data.dunningHold })
    : null;

  return (
    <>
      <RechnungKopf data={data} inhaber={inhaber} action={{ busy, run }} cancelled={cancelled} />
      <NoticeBanner notice={notice} />

      <div className="grid-main">
        <RechnungVorschau
          id={invoice.id}
          title={`PDF der ${belegartWorte(invoice.documentType).wort} ${invoice.number}`}
          fremd={invoice.externalSource === "fremdsystem"}
          nurXml={invoice.xmlFileSha256 !== null}
          karte
        />
        <div className="stack">
          <RechnungAngaben data={data} cancelled={cancelled} action={{ busy, run }} />

          <VersandKarte
            data={data}
            inhaber={inhaber}
            primaer={schritt === "senden"}
            formOffen={mailing?.kind === "rechnung"}
            notice={mailNotice}
            onSend={() => startMail("rechnung", invoice.id)}
            onDone={mailDone}
            onCancel={() => {
              setMailing(null);
              focusOpenMail();
            }}
            onNotice={setMailNotice}
          />

          <Ratenzahlung
            data={data}
            inhaber={inhaber}
            mailingId={mailing?.kind === "ratenzahlung" ? mailing.id : undefined}
            onMail={(id) => startMail("ratenzahlung", id)}
            onMailDone={mailDone}
          />

          <Mahnverlauf
            data={data}
            inhaber={inhaber}
            mahnwesen={mahnwesen}
            primaer={schritt === "mahnen"}
            mailingId={mailing?.kind === "mahnung" ? mailing.id : undefined}
            onMail={(id) => startMail("mahnung", id)}
            onMailDone={mailDone}
          />

          {inhaber && zeigtZahlungskarte(invoice.kind, data.payments.length, data.open) && (
            <Payments
              invoiceId={invoice.id}
              payments={data.payments}
              open={data.open}
              cashable={kasse && invoice.kind !== "storno" && invoice.currency === "EUR"}
              zahlungVonHand={data.zahlungVonHand}
              ratenMoeglich={data.ratenMoeglich}
            />
          )}

          {inhaber && invoice.kind !== "storno" && <Ausbuchungen ausbuchbar={data.ausbuchbar} writeOffs={data.writeOffs} aktionen={ausbuchen} />}

          {invoice.status === "final" && invoice.kind !== "storno" && (
            <RechnungVerrechnung invoiceId={invoice.id} art={invoice.documentType ?? data.corrects?.documentType} readOnly={!inhaber} />
          )}

          <RechnungWeiteres data={data} inhaber={inhaber} ausbuchen={ausbuchen} />

          {correctedBy.length > 0 && <Korrekturen correctedBy={correctedBy} />}

          {canAmend && <Korrigieren data={data} action={{ busy, run, setNotice }} />}
        </div>
      </div>
    </>
  );
}

/** Storno oder Rechnungskorrektur; das Storno erst nach der Rückfrage mit Nummer, Kunde und Betrag. Danach geht es zum neuen Beleg */
function Korrigieren({ data, action }: { data: Detail; action: Pick<ReturnType<typeof useAction>, "busy" | "run" | "setNotice"> }) {
  const { invoice, correctedBy } = data;
  const { wort, mehrzahl } = belegartWorte(invoice.documentType);
  const router = useRouter();
  const navigate = useNavigate();
  const cancel = useServerFn(cancelFinalInvoice);
  const correct = useServerFn(correctFinalInvoice);
  const [confirming, setConfirming] = useState(false);
  const onCancel = () => {
    void action.run(async () => {
      const storno = await cancel({ data: invoice.id });
      await router.invalidate();
      await navigate({ to: "/rechnungen/$id", params: { id: storno.id } });
    });
  };
  const onCorrect = (selection?: CorrectionSelection) =>
    action.run(async () => {
      const draft = await correct({ data: { id: invoice.id, selection } });
      await navigate({ to: "/rechnungen/$id", params: { id: draft.id } });
    });
  const buyer = invoice.buyer as { name: string } | null;
  const nummern = positionNumbers(data.lines, invoice.groupedNumbering);
  const hatKorrekturen = correctedBy.some((c) => c.kind === "korrektur" && c.status === "final");
  return (
    <section className="card" aria-labelledby="amend-heading">
      <h2 id="amend-heading">Korrigieren</h2>
      <p className="small muted" style={{ margin: 0 }}>
        Festgeschriebene {mehrzahl} bleiben unverändert.
      </p>
      <ConfirmDialog
        open={confirming}
        title={`${wort} stornieren?`}
        facts={[
          { label: "Nummer", value: invoice.number ?? "–" },
          ...(buyer ? [{ label: "Kunde", value: kaeuferAnzeige(buyer) }] : []),
          { label: "Betrag", value: formatEuro(invoice.gross), strong: true },
        ]}
        confirmLabel="Stornieren"
        danger
        onConfirm={onCancel}
        onClose={() => setConfirming(false)}
      >
        <p>
          Es wird sofort eine Stornorechnung mit neuer Nummer erzeugt.
          {hatKorrekturen && " Jede festgeschriebene Korrektur bekommt ein eigenes Storno."}
        </p>
        {data.empfaengerFehlt && (
          <div className="banner banner-warn" role="status">
            {EMPFAENGER_FEHLT}
          </div>
        )}
      </ConfirmDialog>
      <KorrekturAktionen
        art={invoice.documentType}
        busy={action.busy}
        positionen={data.lines.flatMap((line, i) => (line.deductionOf ? [] : [{ ...line, nummer: nummern[i]! }]))}
        waehrung={invoice.currency}
        preise={invoice.priceMode}
        rest={data.correctionRemainder}
        gesperrt={data.lines.some((line) => line.kaution) ? `${KORREKTUR_MIT_KAUTION}.` : null}
        onCancel={() => setConfirming(true)}
        onCorrect={onCorrect}
      />
      {data.uebernahme && (
        <div className="actions">
          <UebernahmeZuruecknehmen data={data} action={action} />
        </div>
      )}
    </section>
  );
}
