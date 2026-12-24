import { existsSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { compileMockEric } from "../test-fixtures/mock-eric.ts";
import { angekommenMoeglich } from "./ausgang.ts";
import { EricProcessClient } from "./process-client.ts";
import { buildUstvaXml, TEST_HERSTELLER_ID } from "./xml.ts";

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, rm: vi.fn(fs.rm) };
});

/** Voranmeldung, deren Kz 83 den Stub-Worker oder das nachgebaute ERiC steuert */
const xml = (kz83: string, test = false) =>
  buildUstvaXml({
    period: { year: 2026, month: 2 },
    steuernummer13: "9198011310010",
    figures: { kz81: 100_000, kz86: 0, kz66: 0, kz83: 19_000 },
    datenlieferant: { name: "A", strasse: "B", plz: "1", ort: "C" },
    herstellerId: TEST_HERSTELLER_ID,
    produktVersion: "0.1.0",
    test,
  }).replace("<Kz83>", `<Kz83>${kz83}`);
const senden = (client: EricProcessClient, kz83: string, test = false) => client.send(xml(kz83, test), new Uint8Array([1]), "1234", { test });

describe("Ausgang einer Echtübermittlung ohne Antwort von ERiC (#3825)", () => {
  const workerPath = fileURLToPath(new URL("../test-fixtures/worker-gesendet.mjs", import.meta.url));
  const client = new EricProcessClient({ ericHome: "/opt/eric", workerPath, timeoutMs: 500 });

  it.each([
    ["HAENGT", /Zeitüberschreitung/],
    ["ABSTURZ", /Signal SIGSEGV/],
    ["ENDE", /Exit-Code 3/],
    ["FEHLER", /kaputt/],
  ])("%s: nach der Übergabe an ERiC unklar, vorher und beim Testen ein Fehler", async (ende, meldung) => {
    expect(await senden(client, ende)).toMatchObject({ ok: false, unklar: true, message: expect.stringMatching(meldung) });
    for (const sicher of [await senden(client, `VORHER ${ende}`), await senden(client, ende, true)]) {
      expect(sicher).toMatchObject({ ok: false, message: expect.stringMatching(meldung) });
      expect(sicher).not.toHaveProperty("unklar");
    }
  });

  it("nimmt Steuerzeichen aus der Fehlerausgabe, die Postgres nicht speichern kann", async () => {
    const result = await senden(client, "ENDE NUL");
    expect(result).toMatchObject({ unklar: true, message: "ERiC-Prozess abgestürzt (Exit-Code 3): corrupted: x" });
  });

  it("lässt sich das temporäre Verzeichnis nicht löschen, bleibt die Antwort von ERiC erhalten", async () => {
    const fehler = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(rm).mockRejectedValueOnce(new Error("EACCES"));
    const result = await senden(client, "ANGENOMMEN");
    const dir = result.responseXml;
    rmSync(dir, { recursive: true });
    expect(result).toMatchObject({ ok: true, transferTicket: "tt-123" });
    expect(fehler).toHaveBeenCalledWith("ERiC: temporäres Verzeichnis nicht gelöscht", expect.objectContaining({ dir }));
    fehler.mockRestore();
  });

  it("startet der Prozess nicht, ist nichts gesendet", async () => {
    const ohneProgramm = new EricProcessClient({ ericHome: "/opt/eric", workerPath, workerCommand: ["/gibt/es/nicht"] });
    const result = await senden(ohneProgramm, "HAENGT");
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty("unklar");
  });
});

describe("angekommenMoeglich", () => {
  // Codes und Namen aus eric_fehlercodes.h, ERiC 45.2.6.0
  it.each([
    [-1, "ERiC endete ohne Antwort"],
    [610001001, "GLOBAL_UNKNOWN"],
    [610001032, "GLOBAL_INTERNER_FEHLER"],
    [610001041, "GLOBAL_PUFFER_UEBERLAUF, auch die Antwort ist ein Puffer"],
    [610001046, "GLOBAL_LOG_EXCEPTION, auch nach dem Senden"],
    [610101295, "ERR_XMLTAG_NICHT_GEFUNDEN, vielleicht in der Antwort"],
    [610201130, "CRYPT_E_ESICL_EXCEPTION"],
    [610201208, "CRYPT_E_INTERN"],
    [610301001, "IO_FEHLER, keine genaueren Informationen"],
    [610101999, "gibt es nicht: ein Code einer neueren Version"],
    [610101279, "ERR_NORESPONSE"],
    [610101283, "ERR_TIMEOUT"],
    [610101271, "ERR_SEND"],
    [610201125, "CRYPT_E_DECRYPT, Antwort nicht lesbar"],
    [610501004, "PRINT_UNGUELTIGER_DATEI_PFAD, gedruckt wird nach dem Senden"],
  ])("%i (%s): ja", (code) => {
    expect(angekommenMoeglich(code)).toBe(true);
  });

  it.each([
    [610001002, "GLOBAL_PRUEF_FEHLER"],
    [610101210, "ERR_XML_THEADER, ELSTER lehnt ab"],
    [610101292, "ERR_XML_NHEADER, ELSTER lehnt ab"],
    [610101276, "ERR_PROXYCONNECT"],
    [610101278, "ERR_CONNECTSERVER"],
    [610101282, "ERR_SEND_INIT"],
    [610001019, "GLOBAL_ECHTFALL_NICHT_ERLAUBT"],
    [610001042, "GLOBAL_DATENARTVERSION_UNBEKANNT, Plugin fehlt"],
    [610201106, "CRYPT_E_PIN_WRONG"],
    [610201112, "CRYPT_E_P12_DECODE, kein lesbares Zertifikat"],
    [610301200, "IO_READER_SCHEMA_VALIDIERUNGSFEHLER"],
  ])("%i (%s): nein", (code) => {
    expect(angekommenMoeglich(code)).toBe(false);
  });
});

const mockHome = compileMockEric(45);
afterAll(() => {
  if (mockHome) rmSync(mockHome, { recursive: true, force: true });
});

// Der echte Worker gegen eine nachgebaute libericapi.so (nur mit C-Compiler)
describe.skipIf(!mockHome)("Echtübermittlung mit Mock-ERiC 45 über koffi", () => {
  const client = () => new EricProcessClient({ ericHome: mockHome!, logDir: mockHome! });

  it("ERiC wartet beim echten Senden 90 s auf ELSTER, sonst wie voreingestellt", async () => {
    expect((await senden(client(), "")).responseXml).toContain("<E>transfer.response_timeout=90</E>");
    expect((await senden(client(), "", true)).responseXml).toContain("<E>-</E>");
    expect((await client().validate(xml(""))).responseXml).toContain("<E>-</E>");
  });

  it("ein Absturz in der Bibliothek und ein Code ohne Antwort sind unklar, eine Ablehnung nicht", async () => {
    expect(await senden(client(), "CRASH")).toMatchObject({ ok: false, unklar: true, message: expect.stringContaining("Signal SIGSEGV") });
    expect(await senden(client(), "ANTWORT610101283")).toMatchObject({ ok: false, unklar: true, code: 610101283 });
    expect(await senden(client(), "ANTWORT610101283", true)).not.toHaveProperty("unklar");
    const abgelehnt = await senden(client(), "ANTWORT610101210");
    expect(abgelehnt).toMatchObject({ ok: false, code: 610101210 });
    expect(abgelehnt).not.toHaveProperty("unklar");
  });

  it("lässt sich ERiC nicht laden oder das Zertifikat nicht öffnen, ist nichts gesendet", async () => {
    const ohneBibliothek = join(mockHome!, "gibt-es-nicht");
    expect(existsSync(ohneBibliothek)).toBe(false);
    const result = await senden(new EricProcessClient({ ericHome: ohneBibliothek }), "");
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty("unklar");
  });
});
