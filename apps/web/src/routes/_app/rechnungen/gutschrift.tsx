import { computeInvoiceTotals, formatEuro } from "@haben/core";
import { Link, createFileRoute } from "@tanstack/react-router";
import { ConfirmDialog } from "../../../components/ConfirmDialog.tsx";
import { savedAsChoice } from "../../../components/ContactCombobox.tsx";
import { NewContactDialog } from "../../../components/NewContactDialog.tsx";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { VerlassenNachfragen } from "../../../components/VerlassenNachfragen.tsx";
import { menueGruppe } from "../../../lib/menue-gruppe.ts";
import { tabTitel } from "../../../lib/tab-titel.ts";
import { useFokusNachSperre } from "../../../lib/use-fokus-nach-sperre.ts";
import { getNewSelfBilling } from "../../../server/functions/self-billings.ts";
import { SelfBillingDetails, SelfBillingLines } from "./-gutschrift-karten.tsx";
import { useSelfBilling } from "./-gutschrift-zustand.ts";

export const Route = createFileRoute("/_app/rechnungen/gutschrift")({
  loader: () => getNewSelfBilling(),
  head: () => ({ meta: [{ title: tabTitel("Gutschrift an Lieferanten") }] }),
  component: SelfBillingPage,
});

const FORM_ID = "gutschrift-form";

/** Gutschrift an einen Lieferanten (§ 14 Abs. 2 Satz 5 UStG, #1208): Haben schreibt sie fest und bucht den Beleg dazu */
function SelfBillingPage() {
  const data = Route.useLoaderData();
  const form = useSelfBilling(data);
  const { busy, fields } = form;
  useFokusNachSperre(busy);
  const total = computeInvoiceTotals(form.parsed, fields.smallBusiness ? "netto" : fields.priceMode).gross;
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">{menueGruppe("/rechnungen")}</div>
          <h1>Gutschrift an Lieferanten</h1>
        </div>
        <div className="actions editor-actions">
          <Link to="/rechnungen" className="btn">
            Abbrechen
          </Link>
          <button type="submit" form={FORM_ID} className="btn btn-primary" disabled={busy}>
            Festschreiben
          </button>
        </div>
      </div>
      <VerlassenNachfragen geaendert={form.dirty} />
      <NoticeBanner notice={form.notice} />
      <form ref={form.check.form} id={FORM_ID} className="stack" onSubmit={form.submit} noValidate>
        <fieldset className="stack fieldset-plain" disabled={busy}>
          <SelfBillingDetails form={form} data={data} />
          <SelfBillingLines form={form} data={data} />
        </fieldset>
      </form>
      <ConfirmDialog
        open={form.confirming}
        title="Gutschrift festschreiben?"
        confirmLabel="Festschreiben"
        onClose={() => form.setConfirming(false)}
        onConfirm={form.save}
        facts={[
          { label: "Lieferant", value: form.supplier?.name ?? "" },
          { label: "Du zahlst", value: formatEuro(total), strong: true },
        ]}
      >
        <p>
          Haben vergibt eine Gutschriftsnummer, speichert das PDF mit der E-Rechnung und bucht es gleich als Beleg. Schick es danach selbst an den Lieferanten:
          Erst dann gilt die Gutschrift als Rechnung.
        </p>
      </ConfirmDialog>
      <NewContactDialog
        rolle="lieferant"
        name={form.newName}
        onClose={() => form.setNewName(null)}
        onPickExisting={form.chooseSupplier}
        onSaved={(contact) => {
          form.setNewContact(savedAsChoice(contact));
          form.chooseSupplier(contact.id);
        }}
      />
    </>
  );
}
