import type { AdditionalDocumentReference, Invoice } from "@speicherstadt/einvoice/model";
import { withoutInvalidXmlChars } from "./daten-werte.ts";
import { presentReferences } from "./format.ts";
import type { InvoiceDocument } from "./types.ts";

type References = Pick<
  Invoice,
  | "cbc:AccountingCost"
  | "cac:OrderReference"
  | "cac:DespatchDocumentReference"
  | "cac:ReceiptDocumentReference"
  | "cac:OriginatorDocumentReference"
  | "cac:ContractDocumentReference"
  | "cac:AdditionalDocumentReference"
  | "cac:ProjectReference"
>;

/**
 * Referenzen des Belegs (BT-11 bis BT-19) an ihrem Feld des Rechnungsmodells; wo es im CII und UBL steht, regelt
 * @speicherstadt/einvoice. cbc:ID ist in cac:OrderReference Pflicht: ohne Bestellnummer steht dort „NA“ (PEPPOL BIS
 * Billing 3.0, cac:OrderReference/cbc:ID). Im CII entfällt das, BT-13 fehlt dann einfach.
 */
export function documentReferences(doc: InvoiceDocument): References {
  const refs = presentReferences(doc.references);
  return {
    ...(refs.buyerAccounting ? { "cbc:AccountingCost": refs.buyerAccounting } : {}),
    ...(refs.buyerOrder || refs.sellerOrder
      ? { "cac:OrderReference": { "cbc:ID": refs.buyerOrder ?? "NA", ...(refs.sellerOrder ? { "cbc:SalesOrderID": refs.sellerOrder } : {}) } }
      : {}),
    ...(refs.despatchAdvice ? { "cac:DespatchDocumentReference": { "cbc:ID": refs.despatchAdvice } } : {}),
    ...(refs.receivingAdvice ? { "cac:ReceiptDocumentReference": { "cbc:ID": refs.receivingAdvice } } : {}),
    ...(refs.tender ? { "cac:OriginatorDocumentReference": { "cbc:ID": refs.tender } } : {}),
    ...(refs.contract ? { "cac:ContractDocumentReference": { "cbc:ID": refs.contract } } : {}),
    // Abrechnungsobjekt mit Schema nach UNTDID 1153 (BT-18-1); der Typ 130 trennt es von den Unterlagen (BG-24)
    ...(refs.invoicedObject
      ? {
          "cac:AdditionalDocumentReference": [
            {
              "cbc:ID": refs.invoicedObject,
              ...(refs.invoicedObjectScheme ? { "cbc:ID@schemeID": refs.invoicedObjectScheme } : {}),
              "cbc:DocumentTypeCode": "130" as const,
            },
          ],
        }
      : {}),
    ...(refs.project ? { "cac:ProjectReference": { "cbc:ID": refs.project } } : {}),
  };
}

/**
 * Hängt die rechnungsbegründenden Unterlagen (BG-24) an, hinter das Abrechnungsobjekt. Erst nach der Prüfung auf ungültige
 * Zeichen: Die Datei steht als Base64 darin, geprüft werden nur Kennung, Beschreibung und Dateiname.
 */
export function withSupportingDocuments(invoice: Invoice, doc: InvoiceDocument): Invoice {
  const unterlagen = supportingDocumentReferences(doc);
  if (unterlagen.length === 0) return invoice;
  return { ...invoice, "cac:AdditionalDocumentReference": [...(invoice["cac:AdditionalDocumentReference"] ?? []), ...unterlagen] };
}

/** Rechnungsbegründende Unterlagen (BG-24): Kennung (BT-122), Beschreibung (BT-123), Datei als Base64 (BT-125) */
function supportingDocumentReferences(doc: InvoiceDocument): AdditionalDocumentReference[] {
  return (doc.supportingDocuments ?? []).map((unterlage) => {
    const { id, description, filename } = withoutInvalidXmlChars({ id: unterlage.id, description: unterlage.description, filename: unterlage.filename });
    return {
      "cbc:ID": id,
      ...(description?.trim() ? { "cbc:DocumentDescription": description.trim() } : {}),
      "cac:Attachment": {
        "cbc:EmbeddedDocumentBinaryObject": Buffer.from(unterlage.content).toString("base64"),
        "cbc:EmbeddedDocumentBinaryObject@mimeCode": unterlage.mimeCode,
        "cbc:EmbeddedDocumentBinaryObject@filename": filename,
      },
    };
  });
}
