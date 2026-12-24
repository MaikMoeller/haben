import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { LeseAnfrage } from "../../lese-route.ts";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

vi.mock("../../rollen.ts", () => ({ pruefeZugriff: async () => ({ role: "inhaber" }) }));

describe.skipIf(!testDatabaseUrl)("Dateiname beim Rechnungsdownload (Postgres)", () => {
  let sql: postgres.Sql;
  let route: typeof import("../../../routes/api/rechnung/$id.$datei.ts");
  let id: string;
  let ohneVerkaeufer: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    // Umbenannt nach dem Festschreiben: Der Dateiname nennt den Betrieb wie die Rechnung (#2535)
    await sql`insert into company (id, name) values (1, 'Neuer Name GmbH')`;
    const [rechnung] = await sql<{ id: string }[]>`
      insert into invoices (status, locked_at, issue_date, due_date, number, language, variant, format, pdf, xml, seller)
      values ('final', now(), '2026-09-01', '2026-09-15', 'RE/2026/42', 'en', 'abschlag', 'xrechnung-ubl', '%PDF-', '<Invoice/>',
              jsonb_build_object('name', 'Müller & Söhne GmbH'))
      returning id`;
    id = rechnung!.id;
    const [alt] = await sql<{ id: string }[]>`
      insert into invoices (status, locked_at, issue_date, due_date, number, pdf)
      values ('final', now(), '2026-09-01', '2026-09-15', 'RE/2026/43', '%PDF-')
      returning id`;
    ohneVerkaeufer = alt!.id;
    // Hier statt im ersten Testfall: Das erste Laden dauert unter Last länger als dessen Zeitlimit
    route = await import("../../../routes/api/rechnung/$id.$datei.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function dispositionOf(id: string, datei: string) {
    const { handlers } = route.Route.options.server as { handlers: { GET: (args: LeseAnfrage<"id" | "datei">) => Promise<Response> } };
    const request = new Request(`http://localhost/api/rechnung/${id}/${datei}?download`);
    const response = await handlers.GET({ request, params: { id, datei } });
    expect(response.status).toBe(200);
    return response.headers.get("Content-Disposition");
  }

  it.each([
    ["pdf", "Partial-invoice-RE-2026-42-M%C3%BCller-%26-S%C3%B6hne-GmbH.pdf"],
    ["xml", "Partial-invoice-RE-2026-42-ubl-M%C3%BCller-%26-S%C3%B6hne-GmbH.xml"],
  ])("liefert %s mit Belegart, bereinigter Nummer und dem Betrieb der Rechnung im Download-Header", async (datei, name) => {
    expect(await dispositionOf(id, datei)).toBe(`attachment; filename*=UTF-8''${name}`);
  });

  it("lässt den Betrieb weg, wenn an der Rechnung kein Verkäufer steht", async () => {
    expect(await dispositionOf(ohneVerkaeufer, "pdf")).toBe("attachment; filename*=UTF-8''Rechnung-RE-2026-43.pdf");
  });
});
