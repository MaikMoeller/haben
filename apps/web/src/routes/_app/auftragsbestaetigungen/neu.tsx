import { tabTitel } from "../../../lib/tab-titel.ts";
import { computeInvoiceTotals, formatCurrency } from "@haben/core";
import { Link, createFileRoute } from "@tanstack/react-router";
import { z } from "zod/mini";
import { ConfirmDialog } from "../../../components/ConfirmDialog.tsx";
import { savedAsChoice } from "../../../components/ContactCombobox.tsx";
import { NewContactDialog } from "../../../components/NewContactDialog.tsx";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { VerlassenNachfragen } from "../../../components/VerlassenNachfragen.tsx";
import { menueGruppe } from "../../../lib/menue-gruppe.ts";
import { kontaktReferenzen } from "../../../lib/referenzen.ts";
import { useFokusNachSperre } from "../../../lib/use-fokus-nach-sperre.ts";
import { getNewOrderConfirmation } from "../../../server/functions/order-confirmations.ts";
import { formKey, QuotePositions } from "./-bestaetigung-angebot.tsx";
import { CONFIRMATION_FORM_ID, ConfirmationDetails, ConfirmationLines, ConfirmationReferences } from "./-bestaetigung-karten.tsx";
import { type NewConfirmation, useConfirmation } from "./-bestaetigung-zustand.ts";

export const Route = createFileRoute("/_app/auftragsbestaetigungen/neu")({
  validateSearch: z.object({ angebot: z.optional(z.uuid()) }),
  loaderDeps: ({ search }) => ({ angebot: search.angebot }),
  loader: ({ deps }) => getNewOrderConfirmation({ data: deps.angebot ?? null }),
  head: () => ({ meta: [{ title: tabTitel("Neue Auftragsbestätigung") }] }),
  component: OrderConfirmationPage,
});

function OrderConfirmationPage() {
  const data = Route.useLoaderData();
  return <ConfirmationForm key={data.quote ? formKey(data.quote) : "direkt"} data={data} />;
}

function ConfirmationForm({ data }: { data: NewConfirmation }) {
  const form = useConfirmation(data);
  const { busy, quote, direct, check, notice } = form;
  useFokusNachSperre(busy);
  const buyer = quote?.customer ?? form.allContacts.find((contact) => contact.id === form.contactId)?.name ?? "";
  const total = quote ? (form.selection.gross ?? 0) : computeInvoiceTotals(form.parsed, form.priceMode).gross;
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">{menueGruppe("/auftragsbestaetigungen")}</div>
          <h1>Neue Auftragsbestätigung</h1>
        </div>
        {/* Wie im Rechnungseditor oben statt unter dem Formular (DESIGN.md, Beleg-Editoren) */}
        <div className="actions editor-actions">
          {quote ? (
            <Link to="/angebote/$id" params={{ id: quote.id }} className="btn">
              Abbrechen
            </Link>
          ) : (
            <Link to="/auftragsbestaetigungen" className="btn">
              Abbrechen
            </Link>
          )}
          <button type="submit" form={CONFIRMATION_FORM_ID} className="btn btn-primary" disabled={busy}>
            Festschreiben
          </button>
        </div>
      </div>
      <NoticeBanner notice={notice} />
      <VerlassenNachfragen geaendert={form.geaendert} />
      <form ref={check.form} id={CONFIRMATION_FORM_ID} className="stack" onSubmit={form.submit} noValidate>
        <fieldset className="stack fieldset-plain" disabled={busy}>
          <ConfirmationDetails form={form} />
          <ConfirmationReferences form={form} />
          {quote && <QuotePositions quote={quote} selection={form.selection} error={check.error} />}
          {direct && <ConfirmationLines form={form} direct={direct} />}
        </fieldset>
      </form>
      <ConfirmDialog
        open={form.confirming}
        title="Auftragsbestätigung festschreiben?"
        confirmLabel="Festschreiben"
        onClose={() => form.setConfirming(false)}
        onConfirm={form.save}
        facts={[
          { label: "Kunde", value: buyer },
          { label: "Brutto", value: formatCurrency(total, quote?.currency ?? "EUR"), strong: true },
        ]}
      >
        {quote && quote.existing.length > 0 && (
          <div className="banner banner-warn" role="status">
            Zu diesem Angebot gibt es schon die Auftragsbestätigung{quote.existing.length > 1 ? "en" : ""}{" "}
            {quote.existing.map((confirmation) => `${confirmation.number}${confirmation.cancelledOn ? " (storniert)" : ""}`).join(", ")}. Festschreiben legt
            eine weitere an. Ersetzt sie eine frühere, rechne nur eine von beiden ab.
          </div>
        )}
        <p>Haben vergibt eine Bestätigungsnummer und speichert das PDF dauerhaft.</p>
      </ConfirmDialog>
      <NewContactDialog
        rolle="kunde"
        name={form.newName}
        onClose={() => form.setNewName(null)}
        onPickExisting={(id) => form.chooseContact(id)}
        onSaved={(contact) => {
          const chosen = { ...savedAsChoice(contact), ...kontaktReferenzen(contact) };
          form.setNewContact(chosen);
          form.chooseContact(contact.id, chosen);
        }}
      />
    </>
  );
}
