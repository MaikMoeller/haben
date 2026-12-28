import type { KontaktBankverbindung } from "@haben/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({}) }));
vi.mock("@tanstack/react-start", async (original) => ({ ...(await original<object>()), useServerFn: (fn: unknown) => fn }));
vi.mock("./FormDialog.tsx", () => ({ FormDialog: ({ children }: { children: unknown }) => children }));
import { BankverbindungSpeichernDialog } from "./BankverbindungSpeichernDialog.tsx";

const HAUSBANK = "DE75512108001245126199";
const NEUE = "DE02120300000000202051";
const bank = (iban: string, extra: Partial<KontaktBankverbindung> = {}): KontaktBankverbindung => ({
  iban,
  bic: "",
  kontoinhaber: "",
  bezeichnung: "",
  bevorzugt: false,
  aktiv: true,
  ...extra,
});
const text = (bankverbindungen: KontaktBankverbindung[]) =>
  renderToStaticMarkup(
    createElement(BankverbindungSpeichernDialog, {
      iban: NEUE,
      kontaktName: "Netzwerk Hosting GmbH",
      bankverbindungen,
      alsWeitere: "Dieser Beleg geht dorthin.",
      onSave: async () => {},
      onClose: () => {},
    }),
  ).replace(/<[^>]+>/g, "");

describe("Im Kontakt speichern (#915)", () => {
  it("sagt bei „Weitere Bankverbindung“, was an die neue IBAN geht und was an der bevorzugten bleibt", () => {
    expect(text([bank(HAUSBANK, { bezeichnung: "Hausbank", bevorzugt: true })])).toContain(
      "Weitere BankverbindungDieser Beleg geht dorthin. Alles andere geht weiter an Hausbank · DE75 5121 0800 1245 1261 99.",
    );
  });

  it("ohne aktive Bankverbindung gibt es nichts zu wählen: Sie wird die bevorzugte", () => {
    expect(text([])).toContain("Der Kontakt hat noch keine Bankverbindung. Diese wird die bevorzugte");
    const aus = text([bank(NEUE, { aktiv: false })]);
    expect(aus).toContain("ist dort aber deaktiviert");
    expect(aus).toContain("Im Kontakt ist keine Bankverbindung aktiv. Diese wird die bevorzugte");
    expect(aus).not.toContain("noch keine Bankverbindung");
  });
});
