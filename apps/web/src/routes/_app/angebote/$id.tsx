import { tabTitel } from "../../../lib/tab-titel.ts";
import { arbeitskostenFelder, discountFromColumns, type UnitLabel } from "@haben/core";
import { createFileRoute } from "@tanstack/react-router";
import { InvoiceAttachments } from "../../../components/InvoiceAttachments.tsx";
import { InvoiceEditor } from "../../../components/InvoiceEditor.tsx";
import { useAction } from "../../../lib/use-action.ts";
import { getQuoteDetail } from "../../../server/functions/quotes.ts";
import { FinalQuote } from "./-finales-angebot.tsx";

export const Route = createFileRoute("/_app/angebote/$id")({
  loader: ({ params }) => getQuoteDetail({ data: params.id }),
  head: ({ loaderData }) => ({
    meta: [{ title: tabTitel(loaderData?.quote.number ? `Angebot ${loaderData.quote.number}` : "Angebotsentwurf") }],
  }),
  component: QuotePage,
});

function QuotePage() {
  const data = Route.useLoaderData();
  const { quote } = data;
  const draftAction = useAction();
  if (quote.status === "draft") {
    return (
      <InvoiceEditor
        // nach dem Speichern mit den gespeicherten Werten neu aufsetzen, auch in derselben Sekunde (#1804)
        key={quote.updatedAt.toISOString()}
        action={draftAction}
        kontext={data.kontext}
        entwurf={{ id: quote.id, version: data.version, issues: data.issues, assistant: data.assistant }}
        kind="angebot"
        initial={{
          contactId: quote.contactId,
          contactPersonId: quote.contactPersonId,
          bankverbindungId: quote.bankverbindungId,
          letterheadProfileId: quote.letterheadProfileId,
          issueDate: quote.issueDate,
          validUntil: quote.validUntil,
          serviceFrom: quote.serviceFrom,
          serviceTo: quote.serviceTo,
          paymentTermDays: 0,
          format: "zugferd",
          intro: quote.intro,
          note: quote.note,
          buyerOrderReference: quote.buyerOrderReference,
          sellerOrderReference: quote.sellerOrderReference,
          despatchAdviceReference: quote.despatchAdviceReference,
          deliveryAddress: quote.deliveryAddress,
          taxTreatment: quote.taxTreatment,
          taxDetails: quote.taxDetails,
          exemptionReason: quote.exemptionReason,
          priceMode: quote.priceMode,
          groupedNumbering: quote.groupedNumbering,
          language: quote.language,
          currency: quote.currency,
          discount: discountFromColumns(quote.discountPercent, quote.discountAmount),
          paymentPlan: quote.paymentPlan,
          paymentPlanInConfirmation: quote.paymentPlanInConfirmation,
          lines: data.lines.map((line) => ({
            description: line.description,
            detail: line.detail,
            itemNumber: line.itemNumber,
            quantity: line.quantity,
            unit: line.unit as UnitLabel,
            unitPrice: line.unitPrice,
            taxRate: line.taxRate as 1900 | 700 | 0,
            discount: discountFromColumns(line.discountPercent, line.discountAmount),
            kind: line.kind,
            ...arbeitskostenFelder(line),
            heading: line.heading,
            textAfter: line.textAfter ?? "",
            subtotalAfter: line.subtotalAfter,
            hidePrice: line.hidePrice,
            imageSha256: line.imageSha256,
            hideImage: line.hideImage,
          })),
        }}
        attachments={(aufklappen, stand) => (
          <InvoiceAttachments kind="angebot" ownerId={quote.id} attachments={data.attachments} editable aufklappen={aufklappen} stand={stand} />
        )}
      />
    );
  }
  return <FinalQuote data={data} />;
}
