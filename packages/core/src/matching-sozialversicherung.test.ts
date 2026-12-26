import { describe, expect, it } from "vitest";
import { suggestSozialversicherung } from "./matching.ts";

const knappschaft = "Deutsche Rentenversicherung Knappschaft-Bahn-See";

describe("suggestSozialversicherung", () => {
  it("schlägt die Abbuchung bis zum offenen Betrag vor", () => {
    expect(suggestSozialversicherung({ amount: -100_00, counterpartyName: knappschaft }, 100_00)?.kind).toBe("sozialversicherung");
    expect(suggestSozialversicherung({ amount: -90_00, counterpartyName: "Minijob-Zentrale" }, 100_00)?.kind).toBe("sozialversicherung");
  });

  it("nicht über dem offenen Betrag, ohne Offenes, beim Eingang oder bei anderer Gegenpartei", () => {
    expect(suggestSozialversicherung({ amount: -100_01, counterpartyName: knappschaft }, 100_00)).toBeNull();
    expect(suggestSozialversicherung({ amount: -100_00, counterpartyName: knappschaft }, 0)).toBeNull();
    expect(suggestSozialversicherung({ amount: 100_00, counterpartyName: knappschaft }, 100_00)).toBeNull();
    expect(suggestSozialversicherung({ amount: -100_00, counterpartyName: "Muster GmbH" }, 100_00)).toBeNull();
  });
});
