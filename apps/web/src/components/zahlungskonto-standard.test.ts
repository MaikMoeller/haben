import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ContactInput } from "../server/modules/stammdaten/index.ts";
import { ContactWeitereAngaben } from "./ContactWeitereAngaben.tsx";
import { InvoicePaymentFields } from "./InvoiceEditorFields.tsx";
import type { InvoiceEditorModel } from "./use-invoice-editor.ts";

// Die Kontaktauswahl im Editor lädt über Server-Funktionen, die ohne Env-Variablen beim Laden scheitern
vi.mock("../server/functions/contacts.ts", () => ({ saveContact: vi.fn(), findContactsByUstIdFn: vi.fn(), getContactDetail: vi.fn() }));
vi.mock("../server/functions/bankverbindungen.ts", () => ({ getBankverbindungAuswahl: vi.fn() }));
vi.mock("../server/functions/markenprofile.ts", () => ({ getMarkenprofilAuswahl: vi.fn() }));
vi.mock("../server/functions/company.ts", () => ({ getKontaktVorgaben: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: vi.fn() }), Link: () => null }));

/*
 * „Standard“ im Feld Zahlungskonto nennt das Konto, das ohne Wahl auf den Beleg kommt (#245, draftSeller): das des
 * Markenprofils, sonst das aus den Firmendaten. Geprüft an den beiden Stellen, die das Feld zeigen.
 */

const FIRMA = "DE89370400440532013000";
const NORD = "DE02120300000000202051";
const konten = [{ id: "nord", bezeichnung: "Konto Nord", iban: NORD }];
const profile = [
  { id: "standard", name: "Standard", isDefault: true, bankverbindungId: null },
  { id: "studio", name: "Studio", isDefault: false, bankverbindungId: "nord" },
];

describe("„Standard“ im Feld Zahlungskonto mit Markenprofil (#245)", () => {
  it("am Kontakt mit Profil: das Konto des Profils", () => {
    const html = renderToStaticMarkup(
      createElement(ContactWeitereAngaben, {
        initial: {
          leitwegId: "",
          unsereLieferantennummer: "",
          debitorNr: null,
          kreditorNr: null,
          hourlyRateCents: null,
          defaultFormat: null,
          bankverbindungId: null,
          letterheadProfileId: "studio",
        } as unknown as ContactInput,
        ownSkonto: false,
        onOwnSkonto: () => {},
        skontoRows: [],
        onSkontoRows: () => {},
        offen: true,
        onOffen: () => {},
        bankverbindungen: { liste: konten, standardIban: FIRMA },
        markenprofile: profile,
      }),
    );
    expect(html).toContain("Standard (DE02 1203 0000 0000 2020 51)");
    expect(html).not.toContain("Standard (DE89 3704 0044 0532 0130 00)");
  });

  it("im Angebot mit Profil: das Konto des Profils", () => {
    const editor = {
      quote: true,
      kind: "angebot",
      alreadyPaid: false,
      factoring: null,
      skontoAllowed: false,
      editable: true,
      bankverbindungen: konten,
      bankverbindungId: "",
      standardIban: FIRMA,
      markenprofile: profile,
      letterheadProfileId: "studio",
      setBankverbindungId: () => {},
      touch: (f: unknown) => f,
      error: () => undefined,
    } as unknown as InvoiceEditorModel;
    const html = renderToStaticMarkup(createElement(InvoicePaymentFields, { editor }));
    expect(html).toContain("Standard (DE02 1203 0000 0000 2020 51)");
    expect(html).not.toContain("Standard (DE89 3704 0044 0532 0130 00)");
  });
});
