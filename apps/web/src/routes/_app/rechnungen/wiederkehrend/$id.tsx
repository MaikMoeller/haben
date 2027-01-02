import { tabTitel } from "../../../../lib/tab-titel.ts";
import { formatEuro, kuendigungstermin, letzteRechnungNachKuendigung, type ServicePeriodMode, type TaxTreatment, type UnitLabel } from "@haben/core";
import { Link, createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { MoreActionsMenu } from "../../../../components/MoreActionsMenu.tsx";
import { useDocumentPreview } from "../../../../components/DocumentPreview.tsx";
import { PreviewButton } from "../../../../components/PreviewButton.tsx";
import { RECURRING_FORM_ID, RecurringForm } from "../../../../components/RecurringForm.tsx";
import { RecurringInvoiceStatus } from "../../../../components/RecurringStatus.tsx";
import { formatDate, formatDateTime } from "../../../../lib/format.ts";
import { NoticeBanner } from "../../../../components/NoticeBanner.tsx";
import { referenzWerte } from "../../../../lib/referenzen.ts";
import { useAction } from "../../../../lib/use-action.ts";
import { laufzeitAus, letzteRechnungHinweis } from "../../../../lib/vertragslaufzeit.ts";
import {
  checkOffRecurringKuendigung,
  getRecurringDetail,
  removeRecurring,
  reopenRecurringKuendigung,
  saveRecurring,
} from "../../../../server/functions/recurring.ts";
import { ConfirmDialog } from "../../../../components/ConfirmDialog.tsx";
import { KuendigungKarte } from "../../../../components/KuendigungKarte.tsx";

export const Route = createFileRoute("/_app/rechnungen/wiederkehrend/$id")({
  loader: ({ params }) => getRecurringDetail({ data: params.id }),
  head: ({ loaderData }) => ({ meta: [{ title: tabTitel(loaderData?.recurring.name ?? "Vorlage") }] }),
  component: RecurringDetailPage,
});

type Vorlage = Awaited<ReturnType<typeof getRecurringDetail>>["recurring"];

/** Gespeicherte Vorlage als Anfangswerte des Formulars */
const eingaben = (recurring: Vorlage) => ({
  name: recurring.name,
  active: recurring.active,
  contactId: recurring.contactId,
  format: recurring.format,
  paymentTermDays: recurring.paymentTermDays,
  intro: recurring.intro,
  note: recurring.note,
  propertyRetention: recurring.propertyRetention,
  ...referenzWerte(recurring),
  groupedNumbering: recurring.groupedNumbering,
  taxTreatment: recurring.taxTreatment as TaxTreatment,
  taxDetails: recurring.taxDetails,
  exemptionReason: recurring.exemptionReason,
  priceMode: recurring.priceMode,
  lines: recurring.lines.map((l) => ({ ...l, detail: l.detail ?? "", unit: l.unit as UnitLabel, taxRate: l.taxRate as 1900 | 700 | 0 })),
  recurrence: recurring.recurrence,
  nextDate: recurring.nextDate,
  anchorDay: recurring.anchorDay,
  endDate: recurring.endDate,
  servicePeriod: recurring.servicePeriod as ServicePeriodMode,
  mode: recurring.mode,
  sendByMail: recurring.sendByMail,
  paymentMethod: recurring.paymentMethod,
  letterheadProfileId: recurring.letterheadProfileId,
  contactPersonId: recurring.contactPersonId,
  laufzeit: laufzeitAus(recurring),
});

function RecurringDetailPage() {
  const {
    recurring,
    attachments,
    gespeicherterKunde,
    invoices,
    contacts,
    textBlocks,
    units,
    articles,
    defaults,
    sevdesk,
    fastbill,
    moco,
    lexoffice,
    kostenstellen,
    markenprofile,
    contactPersons,
    today,
  } = Route.useLoaderData();
  const router = useRouter();
  const navigate = useNavigate();
  const save = useServerFn(saveRecurring);
  const remove = useServerFn(removeRecurring);
  const { busy, notice, run } = useAction();
  const preview = useDocumentPreview();
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link to="/rechnungen/wiederkehrend">Wiederkehrende Rechnungen</Link> › Vorlage
          </div>
          <div className="title-with-status">
            <h1>{recurring.name}</h1>
            <RecurringInvoiceStatus active={recurring.active} lastError={recurring.lastError} />
          </div>
        </div>
        {/* Wie im Rechnungseditor: Speichern oben, Löschen im ⋯ (DESIGN.md, Beleg-Editoren); löschen lässt sich nur eine
            Vorlage, aus der noch keine Rechnung entstanden ist, und nicht, solange sie speichert */}
        <div className="actions editor-actions">
          <PreviewButton preview={preview} />
          <button type="submit" form={RECURRING_FORM_ID} className="btn btn-primary" disabled={busy}>
            Speichern
          </button>
          {invoices.length === 0 && (
            <MoreActionsMenu items={[{ key: "loeschen", label: "Vorlage löschen", danger: true, disabled: busy, onSelect: () => setConfirmingDelete(true) }]} />
          )}
        </div>
      </div>
      <ConfirmDialog
        open={confirmingDelete}
        title={`${recurring.name} löschen?`}
        confirmLabel="Vorlage löschen"
        danger
        onConfirm={() =>
          run(async () => {
            await remove({ data: recurring.id });
            await navigate({ to: "/rechnungen/wiederkehrend" });
          })
        }
        onClose={() => setConfirmingDelete(false)}
      >
        <p>Die Vorlage wird endgültig entfernt, mit ihren Anhängen. Das lässt sich nicht rückgängig machen.</p>
      </ConfirmDialog>
      {recurring.lastError && (
        <div className="banner" role="alert">
          {recurring.lastError}
        </div>
      )}
      <NoticeBanner notice={notice} />
      <RecurringForm
        // Mit Millisekunden: String(Date) endet bei der Sekunde, zwei Aktionen in derselben Sekunde ließen das Formular stehen
        key={recurring.updatedAt.toISOString()}
        initial={eingaben(recurring)}
        gespeicherterKunde={gespeicherterKunde}
        contacts={contacts}
        contactPersons={contactPersons}
        textBlocks={textBlocks}
        units={units}
        articles={articles}
        kostenstellen={kostenstellen}
        markenprofile={markenprofile}
        kleinunternehmer={defaults.kleinunternehmer}
        busy={busy}
        run={run}
        preview={preview}
        erfolg="Gespeichert."
        anhaenge={{ id: recurring.id, dateien: attachments }}
        onSubmit={async (values) => {
          await save({ data: { id: recurring.id, recurring: values } });
          await router.invalidate({ sync: true });
        }}
        seite={
          <>
            <Kuendigung recurring={recurring} heute={today} busy={busy} run={run} />
            {sevdesk && <SevdeskOrigin origin={sevdesk} />}
            {fastbill && <ImportOrigin program="FastBill" stop="Stoppe die Vorlage vorher in FastBill" hints={fastbill.hints} />}
            {moco && <ImportOrigin program="MOCO" stop="Beende die Zusatzleistungen vorher in MOCO" hints={moco.hints} />}
            {lexoffice && <ImportOrigin program="Lexware Office" stop="Beende die Serienvorlage vorher in Lexware Office" hints={lexoffice.hints} />}
            <section className="card stack" aria-labelledby="history-heading">
              <h2 id="history-heading">Erzeugte Rechnungen</h2>
              {recurring.lastRunAt && (
                <p className="small muted" style={{ margin: 0 }}>
                  Zuletzt geprüft {formatDateTime(recurring.lastRunAt)}
                </p>
              )}
              {invoices.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>
                  Noch keine. Die erste entsteht am {formatDate(recurring.nextDate)}.
                </p>
              ) : (
                <div className="table">
                  {invoices.map((invoice) => (
                    <Link key={invoice.id} to="/rechnungen/$id" params={{ id: invoice.id }} className="table-row recurring-history-cols">
                      <div className="small">{formatDate(invoice.issueDate)}</div>
                      <div className="mono small">{invoice.number ?? "Entwurf"}</div>
                      <div className="num">{formatEuro(invoice.gross)}</div>
                    </Link>
                  ))}
                </div>
              )}
            </section>
          </>
        }
      />
    </>
  );
}

const KUENDIGUNG_TEXTE = {
  ende: (tag: string) => `Letzte Rechnung bis ${tag} eintragen`,
  laeuftNoch: "Rechnungen bis dahin entstehen noch.",
  fertig: "Bis dahin entsteht keine Rechnung mehr, die Vorlage wird inaktiv.",
};

/** Kündigungstermin einer aktiven Vorlage mit Laufzeit (#4050) */
function Kuendigung({ recurring, heute, busy, run }: { recurring: Vorlage; heute: string } & Pick<ReturnType<typeof useAction>, "busy" | "run">) {
  const abhaken = useServerFn(checkOffRecurringKuendigung);
  const oeffnen = useServerFn(reopenRecurringKuendigung);
  const termin = recurring.active ? kuendigungstermin(recurring, heute) : null;
  if (!termin) return null;
  const letzte = letzteRechnungNachKuendigung(recurring, termin.vertragsende);
  const texte = { ...KUENDIGUNG_TEXTE, laeuftNoch: letzteRechnungHinweis(letzte, termin.vertragsende) ?? KUENDIGUNG_TEXTE.laeuftNoch };
  return <KuendigungKarte id={recurring.id} ende={letzte.bis} nextDate={recurring.nextDate} {...{ texte, termin, heute, busy, run, abhaken, oeffnen }} />;
}

const SEV_STATUS: Record<string, string> = { "50": "deaktiviert", "100": "aktiv", "1000": "beendet" };

type SevdeskOriginData = {
  status: string;
  billing: "nachfaellig" | "vorschuessig" | "unklar";
  billingEvidence: number;
  placeholders: string[];
  hints: string[];
};

/** Herkunft aus dem Umzug (#472): was Haben abgeleitet hat und was vor dem Aktivieren zu prüfen ist */
function SevdeskOrigin({ origin }: { origin: SevdeskOriginData }) {
  const billing =
    origin.billing === "unklar"
      ? "unklar, in sevDesk nachsehen"
      : `${origin.billing === "nachfaellig" ? "nachfällig" : "vorschüssig"}, abgeleitet aus ${origin.billingEvidence} erzeugten ${origin.billingEvidence === 1 ? "Rechnung" : "Rechnungen"}`;
  return (
    <section className="card stack" aria-labelledby="sevdesk-heading">
      <h2 id="sevdesk-heading">Aus sevDesk übernommen</h2>
      <p className="small" style={{ margin: 0 }}>
        Pausiert, bis du sie prüfst und aktivierst. In sevDesk {SEV_STATUS[origin.status] ?? `Status ${origin.status}`}.
      </p>
      <p className="small" style={{ margin: 0 }}>
        Abrechnung: {billing}.
      </p>
      {origin.placeholders.length > 0 && (
        <p className="small" style={{ margin: 0 }}>
          Platzhalter von sevDesk, als Text übernommen: <span className="mono">{origin.placeholders.join(" ")}</span>
        </p>
      )}
      {origin.hints.length > 0 && (
        <ul className="small" style={{ margin: 0, paddingLeft: 20 }}>
          {origin.hints.map((hint) => (
            <li key={hint}>{hint}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Herkunft aus dem Umzug aus FastBill, MOCO oder Lexware Office: was vor dem Aktivieren zu prüfen ist */
function ImportOrigin({ program, stop, hints }: { program: string; stop: string; hints: string[] }) {
  return (
    <section className="card stack" aria-labelledby="import-origin-heading">
      <h2 id="import-origin-heading">Aus {program} übernommen</h2>
      <p className="small" style={{ margin: 0 }}>
        Pausiert, bis du sie prüfst und aktivierst. {stop}, sonst kommt die Rechnung doppelt.
      </p>
      {hints.length > 0 && (
        <ul className="small" style={{ margin: 0, paddingLeft: 20 }}>
          {hints.map((hint) => (
            <li key={hint}>{hint}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
