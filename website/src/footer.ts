import type { Footer } from "@speicherstadt/docs";

export const footer: Footer = {
  claim: "Open-Source-Buchhaltung für Freiberufler, Selbstständige und kleine Firmen, selbst gehostet.",
  columns: [],
  legal: {
    text: "Lizenz AGPL-3.0",
    links: [
      { label: "Partnerprogramm für IT-Dienstleister, Hoster und Steuerberatungen", href: "https://speicherstadt.org/partner/" },
      { label: "Impressum", href: "https://teufel-it.de/de/impressum/" },
      { label: "Datenschutz", href: "https://speicherstadt.org/datenschutz/" },
    ],
    note: "Keine Steuerberatung. ELSTER und ERiC sind Angebote der Finanzverwaltung; dieses Projekt steht in keiner Verbindung zu ihr. Lexware Office (vormals Lexoffice), sevDesk, FastBill, BuchhaltungsButler, Accountable, WISO und DATEV sind Marken ihrer Inhaber; Haben steht mit diesen Unternehmen nicht in Verbindung und wird von ihnen weder unterstützt noch geprüft.",
  },
};
