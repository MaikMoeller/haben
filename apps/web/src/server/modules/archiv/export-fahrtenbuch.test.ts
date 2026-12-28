import { buildTripLogPdf } from "@haben/dokumente";
import { unzipSync } from "fflate";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LeseAnfrage } from "../../lese-route.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

vi.mock("@haben/dokumente", async (original) => ({ ...(await original<typeof import("@haben/dokumente")>()), buildTripLogPdf: vi.fn() }));
const requireUser = vi.hoisted(() => vi.fn());
vi.mock("../../rollen.ts", async (original) => ({ ...(await original<typeof import("../../rollen.ts")>()), requireUser }));

/* Fahrtenbuch als Datei (#1092): Download je Fahrzeug und Jahresarchiv. Alle Angaben sind erfunden. */

describe.skipIf(!testDatabaseUrl)("Fahrtenbuch als Datei (Postgres, #1092)", () => {
  let sql: postgres.Sql;
  let module: typeof import("../fahrtenbuch/index.ts");
  const actor = "test-user";
  const heute = "2026-12-31";

  beforeAll(async () => {
    sql = await setupTestDb();
    module = await import("../fahrtenbuch/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate trips, vehicles, journal_lines, journal_entries, company, seals, audit_log, audit_chain cascade`;
    await sql`insert into company (id, name) values (1, 'Muster IT')`;
    vi.mocked(buildTripLogPdf).mockReset().mockReturnValue(new TextEncoder().encode("%PDF-"));
    requireUser.mockReset().mockResolvedValue({ id: actor });
  });

  const vehicle = async (name: string, assignment: "privat" | "betrieblich" = "privat") =>
    (await module.createVehicle(actor, { name, licensePlate: "XX-HB 123", assignment, assetId: null, leasedVehicleId: null })).id;
  const trip = (vehicleId: string, startKm: number, endKm: number, day: string) =>
    module.createTrip(
      actor,
      {
        kind: "betrieblich",
        vehicleId,
        startDate: day,
        endDate: day,
        startKm,
        endKm,
        destination: "Musterstadt",
        detour: "",
        purpose: "Termin",
        partner: "",
      },
      heute,
    );

  async function archiv(year: number) {
    const { tripLogFiles } = await import("./export-fahrtenbuch.ts");
    const problems: string[] = [];
    const files = new Map<string, string>();
    for await (const file of tripLogFiles(year, problems, heute)) files.set(file.path, new TextDecoder().decode(file.content as Uint8Array));
    return { files, problems };
  }

  it("nennt Kennzeichen, Zeitraum und Betrieb im Dateinamen", async () => {
    const id = await vehicle("Kombi");
    const april = { von: "2026-04-01", bis: "2026-06-30" };
    expect(await module.tripLogFile(id, april, "pdf", heute)).toMatchObject({ format: "pdf", filename: "Fahrtenbuch-XX-HB-123-2026-Q2-Muster-IT.pdf" });
    expect(await module.tripLogFile(id, april, "csv", heute)).toMatchObject({ format: "csv", filename: "Fahrtenbuch-XX-HB-123-2026-Q2-Muster-IT.csv" });
    expect(await module.tripLogFile(crypto.randomUUID(), april, "csv", heute)).toBeNull();
  });

  it("lädt über die Route nur für den Inhaber und nur gültige Zeiträume", async () => {
    const id = await vehicle("Kombi");
    await trip(id, 0, 100, "2026-05-04");
    const { Route } = await import("../../../routes/api/fahrtenbuch/$format.ts");
    const { handlers } = Route.options.server as { handlers: { GET: (args: LeseAnfrage<"format">) => Promise<Response> } };
    const laden = (format: string, abfrage: string) =>
      handlers.GET({ request: new Request(`http://localhost/api/fahrtenbuch/${format}?${abfrage}`), params: { format } });
    const mai = `fahrzeug=${id}&jahr=2026&zeitraum=m5`;

    const csv = await laden("csv", mai);
    expect(csv.status).toBe(200);
    expect(await csv.text()).toContain("2026-05-04;2026-05-04;Betriebliche Fahrt");
    const pdf = await laden("pdf", mai);
    expect(pdf.headers.get("Content-Type")).toBe("application/pdf");
    expect(pdf.headers.get("Content-Disposition")).toContain("Fahrtenbuch-XX-HB-123-2026-05-Muster-IT.pdf");

    expect((await laden("csv", `fahrzeug=${id}&zeitraum=frei&von=2020-01-01&bis=2026-12-31`)).status).toBe(400);
    for (const [format, abfrage] of [
      ["xml", mai],
      ["csv", "jahr=2026"],
      ["csv", `fahrzeug=${crypto.randomUUID()}&jahr=2026`],
    ] as const)
      expect((await laden(format, abfrage)).status).toBe(404);

    requireUser.mockResolvedValue(new Response("Nein", { status: 403 }));
    expect((await laden("csv", mai)).status).toBe(403);
    expect(requireUser).toHaveBeenCalledWith(expect.any(Request), "inhaber");
  });

  it("legt im Jahresarchiv je Fahrzeug mit Einträgen CSV und PDF ab, gleichnamige getrennt", async () => {
    const [kombi, zweiter, ohne] = [await vehicle("Kombi"), await vehicle("Kombi"), await vehicle("Anhänger")];
    await trip(kombi, 0, 100, "2026-05-04");
    await trip(zweiter, 500, 700, "2026-05-04");
    await trip(ohne, 0, 10, "2025-05-04");
    const { files, problems } = await archiv(2026);
    expect([...files.keys()]).toEqual([
      "fahrtenbuch/Kombi-XX-HB-123.csv",
      "fahrtenbuch/Kombi-XX-HB-123.pdf",
      "fahrtenbuch/Kombi-XX-HB-123-2.csv",
      "fahrtenbuch/Kombi-XX-HB-123-2.pdf",
    ]);
    expect(files.get("fahrtenbuch/Kombi-XX-HB-123.csv")).toContain("2026-05-04;2026-05-04;Betriebliche Fahrt;Musterstadt;;Termin;;0;100;100;");
    expect(problems).toEqual([]);
    expect((await archiv(2024)).files.size).toBe(0);
  });

  it("hält privatanteil.csv frei, auch wenn ein Fahrzeug so heißt", async () => {
    const { id } = await module.createVehicle(actor, {
      ...{ name: "Privatanteil", licensePlate: "–", assignment: "privat", assetId: null, leasedVehicleId: null },
    });
    await trip(id, 0, 100, "2026-05-04");
    expect([...(await archiv(2026)).files.keys()]).toEqual(["fahrtenbuch/Privatanteil-2.csv", "fahrtenbuch/Privatanteil-2.pdf"]);
  });

  it("legt gebuchte Privatanteile mit ihrer Rechnung und Storno ins Jahresarchiv", async () => {
    const { tripLogPostingsFile } = await import("./export-fahrtenbuch.ts");
    const id = await vehicle("Kombi", "betrieblich");
    expect(await tripLogPostingsFile(2026)).toBeNull();
    await trip(id, 0, 80, "2026-04-04");
    await module.createTrip(actor, { kind: "privat", vehicleId: id, startDate: "2026-04-05", endDate: "2026-04-05", startKm: 80, endKm: 100 }, heute);
    const costs = { runningWithVat: 100_000, runningWithoutVat: 0, leasingWithVat: 0, leasingWithoutVat: 0 };
    const input = { vehicleId: id, year: 2026, month: 4, costs, costShare: 10_000 as const, inputVat: true, note: "Kontenliste April" };
    const posting = await module.bookPrivateUse(actor, input, heute);
    await module.reversePrivateUse(actor, posting.id);
    const file = await tripLogPostingsFile(2026);
    expect(file!.path).toBe("fahrtenbuch/privatanteil.csv");
    const [, booked, reversal] = new TextDecoder()
      .decode(file!.content as Uint8Array)
      .trim()
      .split(/\r?\n/);
    expect(booked).toContain("2026;2026-04-30;Kombi;XX-HB 123;100;80;1000,00;0,00;0,00;0,00;0,00;100;0,00;200,00;200,00;38,00;Kontenliste April;nein;");
    expect(reversal).toContain(";-200,00;-200,00;-38,00;Kontenliste April;ja;");

    const { exportYear } = await import("./export.ts");
    const chunks: Uint8Array[] = [];
    for await (const chunk of exportYear(2026, new Date("2026-12-31T10:00:00Z"))) chunks.push(chunk);
    const inArchive = unzipSync(Buffer.concat(chunks))["fahrtenbuch/privatanteil.csv"];
    expect(new TextDecoder().decode(inArchive)).toContain("2026;2026-04-30;Kombi;");
  });

  it("das Archiv enthält die CSV und nennt das fehlende PDF", async () => {
    await trip(await vehicle("Kombi"), 0, 100, "2026-05-04");
    vi.mocked(buildTripLogPdf).mockImplementation(() => {
      throw new Error("Schrift fehlt");
    });
    const { files, problems } = await archiv(2026);
    expect([...files.keys()]).toEqual(["fahrtenbuch/Kombi-XX-HB-123.csv"]);
    expect(problems).toEqual(["Fahrtenbuch XX-HB 123 2026: PDF nicht erstellt – Schrift fehlt"]);
  });
});
