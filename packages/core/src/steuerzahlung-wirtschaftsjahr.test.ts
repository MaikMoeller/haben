import { describe, expect, it } from "vitest";
import { WIRTSCHAFTSJAHR_KALENDERJAHR } from "./wirtschaftsjahr.ts";
import { STEUER_KONTEN, steuerKontierung } from "./steuerzahlung.ts";

/*
 * Steuerzahlung einer GmbH mit Wirtschaftsjahr ab Oktober (#2880): Das Jahr 2026 endet am 30.09.2026, die Rückstellung
 * steht an diesem Tag. Eine Zahlung im November 2026 für 2026 betrifft ein abgeschlossenes Jahr der Bücher und verbraucht
 * die Rückstellung; die Umsatzsteuer bleibt beim Kalenderjahr.
 */
const OKTOBER = { beginnMonat: 10 };

describe("Steuerzahlung im Wirtschaftsjahr ab Oktober", () => {
  it.each(["SKR03", "SKR04"] as const)("%s: Körperschaftsteuer 2026, gezahlt am 15.11.2026, verbraucht die Rückstellung", (kontenrahmen) => {
    const k = STEUER_KONTEN[kontenrahmen];
    const angabe = { art: "kst" as const, jahr: 2026, posten: "steuer" as const };
    expect(steuerKontierung(angabe, -500_000, "2026-11-15", kontenrahmen, "gmbh", false, OKTOBER)).toEqual({
      ok: true,
      konto: k.kstVorjahre,
      rueckstellung: k.rueckstellungKst,
    });
    // Im Kalenderjahr ist dieselbe Zahlung Steuer des laufenden Jahres
    expect(steuerKontierung(angabe, -500_000, "2026-11-15", kontenrahmen, "gmbh", false, WIRTSCHAFTSJAHR_KALENDERJAHR)).toEqual({
      ok: true,
      konto: k.kst,
      rueckstellung: null,
    });
    // Gewerbesteuer 2027, vorausgezahlt im November 2026, gehört zum laufenden Wirtschaftsjahr 2027
    expect(steuerKontierung({ art: "gewst", jahr: 2027, posten: "steuer" }, -100_000, "2026-11-15", kontenrahmen, "gmbh", false, OKTOBER)).toEqual({
      ok: true,
      konto: k.gewst,
      rueckstellung: null,
    });
  });

  it("Umsatzsteuer 2026 im November 2026 bleibt Steuer des laufenden Kalenderjahres", () => {
    const r = steuerKontierung({ art: "ust", jahr: 2026, posten: "steuer" }, -100_000, "2026-11-15", "SKR03", "gmbh", false, OKTOBER);
    expect(r.ok).toBe(false);
  });
});
