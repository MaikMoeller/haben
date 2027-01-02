/*
 * Belegstatus (lexoffice_vouchers.status), Zahlungsstand (payment.status) und Zahlungsart (payment.items[].type) archivierter
 * Belege auf Deutsch. Übersetzt wird nur die Anzeige; gespeichert bleibt, was der Import schrieb, weil ein weiterer Abruf damit vergleicht. Ein unbekannter Wert
 * steht unverändert da, etwa ein Zahlencode von sevDesk.
 *
 * Quellen: Lexware Office https://developers.lexware.io/docs/#filter-parameter-voucherstatus und (blank)
 * #vouchers-endpoint-voucher-properties, FastBill https://apidocs.fastbill.com/fastbill/de/invoice.html, MOCO
 * https://everii-group.github.io/mocoapp-api-docs/sections/invoices.html. Die übrigen Werte setzen die Importe selbst.
 */
const BELEG_STATUSES: Record<string, string> = {
  // Lexware Office
  draft: "Entwurf",
  open: "Offen",
  overdue: "Überfällig",
  paid: "Bezahlt",
  // Gutschrift, voll ausgezahlt oder verrechnet
  paidoff: "Bezahlt",
  voided: "Storniert",
  // Über das Online-Banking beauftragt, bis die Bank ausgeführt hat
  transferred: "Überweisung beauftragt",
  sepadebit: "Einzug per Lastschrift",
  unchecked: "Ungeprüft",
  // Hochgeladene Datei, die Lexware Office noch liest
  blank: "Noch nicht erfasst",
  // FastBill
  unpaid: "Offen",
  issued: "Erstellt",
  teilstorniert: "Teilstorniert",
  // MOCO
  created: "Erstellt",
  sent: "Versendet",
  partially_paid: "Teilweise bezahlt",
  ausgebucht: "Ausgebucht",
  // JSON-Import
  partlyPaid: "Teilweise bezahlt",
  // Papierkram, JSON-Import
  unknown: "Unbekannt",
  // BuchhaltungsButler, WISO
  archiviert: "Archiviert",
};

const PAYMENT_STATUSES: Record<string, string> = {
  balanced: "ausgeglichen",
  cancelled: "storniert",
  openRevenue: "offene Forderung",
  openExpense: "offene Verbindlichkeit",
  // sevDesk, MOCO, FastBill, Papierkram-Export, JSON-Import, Accountable
  open: "offen",
  partlyPaid: "teilweise bezahlt",
  // WISO, Accountable
  paid: "bezahlt",
  // Papierkram
  unknown: "unbekannt",
};

/*
 * Arten der Einzelzahlungen. Lexware Office: https://developers.lexware.io/docs/#payments-endpoint-payments-properties
 * (paymentItemType; die Sicherung aus der Web-Oberfläche nennt dieselben, web/convert.ts). Die übrigen setzen die Importe
 * selbst, sevDesk aus den Korrekturen (effectivePayment).
 */
const PAYMENT_TYPES: Record<string, string> = {
  // Lexware Office
  partPaymentFinancialTransaction: "Bankzahlung",
  partPaymentCreditNote: "Gutschrift",
  partPaymentCashBox: "Kasse",
  manualPayment: "Manuelle Zahlung",
  cashDiscount: "Skonto",
  dunningCosts: "Mahnkosten",
  currencyConversion: "Währungsdifferenz",
  // Lexware Office, MOCO
  irrecoverableReceivable: "Forderungsverlust",
  // sevDesk
  paymentDifference: "Zahlungsdifferenz",
  dunningFee: "Mahnkosten",
  exchangeRateDifference: "Währungsdifferenz",
  unknown: "Unbekannt",
  // WISO, FastBill, MOCO, Papierkram-Export, JSON-Import
  payment: "Zahlung",
  // FastBill, MOCO: Zahlung an einem Storno
  storniert: "Storniert",
};

// hasOwn: Ein Wert wie „constructor“ träfe sonst Object.prototype
const uebersetzt = (texte: Record<string, string>, status: string) => (Object.hasOwn(texte, status) ? texte[status]! : status);

export const belegStatus = (status: string) => uebersetzt(BELEG_STATUSES, status) || "–";

export const zahlungsStatus = (status: string) => uebersetzt(PAYMENT_STATUSES, status);

export const zahlungsArt = (type: string) => uebersetzt(PAYMENT_TYPES, type) || "–";
