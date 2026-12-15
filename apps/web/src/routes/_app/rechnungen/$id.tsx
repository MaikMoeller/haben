import { describeExchangeRate, discountFromColumns, formatExchangeRate, istTabellenkurs, type UnitLabel } from "@haben/core";
import { createFileRoute } from "@tanstack/react-router";
import { InvoiceAttachments } from "../../../components/InvoiceAttachments.tsx";
import { InvoiceEditor } from "../../../components/InvoiceEditor.tsx";
import { InvoiceServiceEntries } from "../../../components/InvoiceServiceEntries.tsx";
import { useAction } from "../../../lib/use-action.ts";
import { getInvoiceDetail } from "../../../server/functions/invoices.ts";
import type { InvoiceEditorProps } from "../../../components/invoice-editor-types.ts";
import { FinalInvoice } from "./-rechnung-festgeschrieben.tsx";

export const Route = createFileRoute("/_app/rechnungen/$id")({
  loader: ({ params }) => getInvoiceDetail({ data: params.id }),
  head: ({ loaderData }) => ({
    meta: [{ title: `${loaderData?.invoice.number ? `Rechnung ${loaderData.invoice.number}` : "Rechnungsentwurf"} · Haben` }],
  }),
  component: InvoicePage,
});

type Detail = Awaited<ReturnType<typeof getInvoiceDetail>>;

function InvoicePage() {
  const data = Route.useLoaderData();
  const { invoice } = data;
  const draftAction = useAction();
  if (invoice.status === "draft") {
    return (
      <>
        <InvoiceEditor
          // nach dem Speichern mit den gespeicherten Werten neu aufsetzen, auch in derselben Sekunde (#1804)
          key={invoice.updatedAt.toISOString()}
          action={draftAction}
          id={invoice.id}
          kind={invoice.kind}
          initial={draftInitial(data, invoice)}
          contacts={data.contacts}
          seller={data.company}
          sellerIssues={data.sellerIssues}
          letterIssues={data.letterIssues}
          issues={data.issues}
          numberCounters={data.numberCounters}
          numberRunning={data.numberRunning}
          numberPerCustomer={data.numberPerCustomer}
          numberFormat={data.numberFormat}
          lastFinalized={data.lastFinalized}
          corrects={data.corrects}
          replaces={data.replaces}
          bundesland={data.bundesland}
          kleinunternehmer={data.kleinunternehmer}
          kleinunternehmerStand={data.kleinunternehmerStand}
          companySkonto={data.companySkonto}
          mandates={data.mandates}
          contactPersons={data.contactPersons}
          bankverbindungen={data.bankverbindungen}
          standardIban={data.standardIban}
          articles={data.articles}
          units={data.units}
          textBlocks={data.textBlocks}
          abschlaege={data.abschlaege}
          quotes={data.quotes}
          tageskurs={data.tageskurs}
          rateInfo={
            invoice.exchangeRate ? describeExchangeRate(invoice.currency, invoice.exchangeRate, invoice.exchangeRateSource, invoice.exchangeRateDate) : null
          }
          attachments={(aufklappen) => <InvoiceAttachments ownerId={invoice.id} attachments={data.attachments} editable aufklappen={aufklappen} />}
          // Bei älteren Korrekturentwürfen bleiben übernommene Abzüge außerhalb der Grundlage des Gesamtrabatts
          keptDeductions={keptDeductions(data, invoice)}
          correctionBasis={data.correctionBasis}
        />
        <Leistungsnachweis data={data} />
      </>
    );
  }
  return (
    <>
      <FinalInvoice data={data} />
      <Leistungsnachweis data={data} />
    </>
  );
}

/** Vorgaben des Editors aus dem Entwurf und den geladenen Zeilen */
function draftInitial(data: Detail, invoice: Detail["invoice"]): InvoiceEditorProps["initial"] {
  return {
    contactId: invoice.contactId,
    contactPersonId: invoice.contactPersonId,
    bankverbindungId: invoice.bankverbindungId,
    issueDate: invoice.issueDate,
    serviceFrom: invoice.serviceFrom,
    serviceTo: invoice.serviceTo,
    paymentTermDays: invoice.paymentTermDays,
    skonto: invoice.skonto,
    format: invoice.format,
    intro: invoice.intro,
    note: invoice.note,
    propertyRetention: invoice.propertyRetention,
    groupedNumbering: invoice.groupedNumbering,
    attachmentsInEInvoice: invoice.attachmentsInEInvoice,
    buyerOrderReference: invoice.buyerOrderReference,
    sellerOrderReference: invoice.sellerOrderReference,
    despatchAdviceReference: invoice.despatchAdviceReference,
    deliveryAddress: invoice.deliveryAddress,
    taxTreatment: invoice.taxTreatment,
    taxDetails: invoice.taxDetails,
    exemptionReason: invoice.exemptionReason,
    priceMode: invoice.priceMode,
    language: invoice.language,
    variant: invoice.variant,
    advanceType: invoice.advanceType,
    currency: invoice.currency,
    // Ein übernommener USt-Kurs bleibt im Feld leer: er folgt dem Leistungsmonat
    exchangeRate: invoice.exchangeRate && !istTabellenkurs(invoice.exchangeRateSource) ? formatExchangeRate(invoice.exchangeRate) : null,
    exchangeRateDate: istTabellenkurs(invoice.exchangeRateSource) ? null : invoice.exchangeRateDate,
    // Schlussrechnung zu einem Angebot: inzwischen festgeschriebene Abschläge dieses Angebots gleich mit vorschlagen
    deducts: [
      ...new Set([
        ...data.lines.flatMap((line) => (line.deductionOf ? [line.deductionOf] : [])),
        ...(invoice.variant === "schluss" && invoice.quoteId ? data.abschlaege.filter((a) => a.quoteId === invoice.quoteId).map((a) => a.id) : []),
      ]),
    ],
    quoteId: invoice.quoteId,
    discount: discountFromColumns(invoice.discountPercent, invoice.discountAmount),
    paymentMethod: invoice.paymentMethod,
    paidVia: invoice.paidVia,
    paidOn: invoice.paidOn,
    sepaMandateId: invoice.sepaMandateId,
    // Abzüge erzeugt Haben beim Speichern; im Editor stehen nur die eigenen Positionen
    lines: data.lines
      .filter((line) => !line.deductionOf)
      .map((line) => ({
        description: line.description,
        detail: line.detail,
        itemNumber: line.itemNumber,
        quantity: line.quantity,
        unit: line.unit as UnitLabel,
        unitPrice: line.unitPrice,
        taxRate: line.taxRate as 1900 | 700 | 0,
        discount: discountFromColumns(line.discountPercent, line.discountAmount),
        arbeitskosten: line.arbeitskosten,
        heading: line.heading,
        subtotalAfter: line.subtotalAfter,
        hidePrice: line.hidePrice,
        // Bezug zur Auftragsbestätigung (#2828): zeigt der Editor nicht, speichert ihn aber wieder mit
        confirmationPosition: line.confirmationPosition,
      })),
  };
}

/** Nur ältere Korrekturentwürfe einer Schlussrechnung haben feste Abzüge */
function keptDeductions(data: Detail, invoice: Detail["invoice"]): InvoiceEditorProps["keptDeductions"] {
  return invoice.kind === "rechnung"
    ? []
    : data.lines.flatMap((line) =>
        line.deductionOf
          ? [
              {
                description: line.description,
                quantity: line.quantity,
                unit: line.unit as UnitLabel,
                unitPrice: line.unitPrice,
                taxRate: line.taxRate as 1900 | 700 | 0,
                deductionOf: line.deductionOf,
              },
            ]
          : [],
      );
}

/** Nachweis der Leistungen, aus denen die Rechnung entstanden ist (#417); im Entwurf mit dem Stundennachweis zum Ansehen (#2397) */
function Leistungsnachweis({ data }: { data: Detail }) {
  const { invoice } = data;
  return (
    <InvoiceServiceEntries
      entries={data.serviceEntries}
      timesheetHref={invoice.status === "draft" ? `/api/entwurf/stundennachweis/${invoice.id}` : undefined}
    />
  );
}
