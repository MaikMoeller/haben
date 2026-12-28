import { tabTitel } from "../../../lib/tab-titel.ts";
import { mitFestemSatz } from "@haben/core";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod/mini";
import { InvoiceEditor } from "../../../components/InvoiceEditor.tsx";
import { customerDraft } from "../../../lib/invoice.ts";
import { kostenstellenDesProfils } from "../../../lib/marken-kostenstellen.ts";
import { texteImProfil } from "../../../lib/standard-texte.ts";
import { getNewInvoice } from "../../../server/functions/invoices.ts";

export const Route = createFileRoute("/_app/rechnungen/neu")({
  /** schluss: Schlussrechnung zu dieser Abschlagsrechnung vorbereiten; kunde: Entwurf für diesen Kunden (Kontaktseite, #1557) */
  validateSearch: z.object({ schluss: z.optional(z.uuid()), kunde: z.optional(z.uuid()) }),
  loader: () => getNewInvoice(),
  head: () => ({ meta: [{ title: tabTitel("Neue Rechnung") }] }),
  component: NewInvoicePage,
});

function NewInvoicePage() {
  const { draft, kontext } = Route.useLoaderData();
  const { schluss, kunde } = Route.useSearch();
  const abschlag = schluss ? kontext.abschlaege.find((a) => a.id === schluss) : undefined;
  // Die Schlussrechnung wählt keinen Ansprechpartner von selbst: Am Abschlag kann „Keiner“ bewusst gewählt sein (#1335)
  const fuerKunde = customerDraft(
    draft,
    kontext.contacts,
    abschlag ? abschlag.contactId : kunde,
    kontext.companySkonto,
    abschlag ? [] : kontext.contactPersons,
    kontext.bankverbindungen,
    kontext.kleinunternehmer,
  );
  // Der leere Entwurf trägt die Texte des Standardprofils; mit dem Kunden kommen die seines Markenprofils (#245)
  const withContact = fuerKunde && { ...fuerKunde, ...texteImProfil(fuerKunde, kontext, "rechnung", null, fuerKunde.letterheadProfileId) };
  // Von einer Abschlagsrechnung aus: dazu Steuer, Preismodus, Referenzen und Angebot; abgezogen werden die offenen
  // Abschläge dieses Angebots, ohne Angebot alle offenen Abschläge des Kunden
  const start =
    abschlag && withContact
      ? {
          ...withContact,
          ...abschlag.references,
          taxTreatment: abschlag.taxTreatment,
          taxDetails: abschlag.taxDetails,
          exemptionReason: abschlag.exemptionReason,
          // Sätze zur Behandlung des Abschlags, nicht zur Vorgabe des Kunden (#2512)
          lines: mitFestemSatz(draft.lines, abschlag.taxTreatment),
          priceMode: abschlag.priceMode,
          propertyRetention: abschlag.propertyRetention,
          groupedNumbering: abschlag.groupedNumbering,
          variant: "schluss" as const,
          quoteId: abschlag.quoteId,
          deducts: kontext.abschlaege
            .filter((a) => a.contactId === withContact.contactId && (!abschlag.quoteId || a.quoteId === abschlag.quoteId))
            .map((a) => a.id),
        }
      : (withContact ?? draft);
  const { defaultKost1Id, defaultKost2Id } = kostenstellenDesProfils(kontext.markenprofile, withContact?.letterheadProfileId);
  const initial = { ...start, defaultKost1Id, defaultKost2Id };
  return <InvoiceEditor key={abschlag ? abschlag.id : (withContact?.contactId ?? "neu")} kontext={kontext} kind="rechnung" initial={initial} />;
}
