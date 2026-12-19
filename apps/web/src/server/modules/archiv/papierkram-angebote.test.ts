import { createPapierkramClient } from "@haben/import";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { LexofficeImportProgress } from "../../db/schema.ts";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

// GET /income/estimates/{id} aus #416: Kundendaten und Positionen stehen nur im Einzelabruf.
function estimate(id: number) {
  return {
    type: "estimate",
    id,
    document_date: "2026-10-16",
    estimate_no: `X-5439-${id}`,
    state: "sent",
    record_state: "active",
    gross: false,
    total_net: 5050.35,
    total_vat: 959.57,
    total_gross: 6009.92,
    billing: { company: "Firma am Beleg" },
    customer: { type: "company", id: 100005, name: "Firma in Papierkram" },
    line_items: [{ type_of: "position", name: "Konzept", description: "Erstentwurf", quantity: 3, price: 117.45, vat_rate: "19%" }],
  };
}

const api = "/api/v1/income/estimates";
const pdf = "%PDF-1.4\n% Papierkram-Angebot\n%%EOF\n";

describe.skipIf(!testDatabaseUrl)("Angebote aus Papierkram (Postgres)", () => {
  let sql: postgres.Sql;
  let importId: string;
  const domain = "muster";

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`select set_config('haben.actor', 'test', false)`;
    await sql`insert into contacts (name, is_customer, papierkram_id) values ('Firma in Haben', true, 'muster/100005')`;
    const [row] = await sql`insert into lexoffice_imports (source, status, progress) values ('papierkram', 'fertig', '{}') returning id`;
    importId = row!.id as string;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function run(details: ReturnType<typeof estimate>[], options: { pdfStatus?: number; listDraft?: number; detailDraft?: number } = {}) {
    const requests: string[] = [];
    const signal = new AbortController().signal;
    const client = createPapierkramClient({
      domain,
      apiKey: "test-token",
      signal,
      fetch: (async (input, init) => {
        expect(init?.method).toBe("GET");
        const { pathname } = new URL(String(input));
        requests.push(pathname);
        if (pathname === api) {
          const entries = details.map(({ id, state, estimate_no }) => ({
            id,
            state: id === options.listDraft ? "draft" : state,
            estimate_no,
          }));
          return Response.json({ type: "list", page: 1, has_more: false, entries });
        }
        for (const raw of details) {
          if (pathname === `${api}/${raw.id}`) return Response.json(raw.id === options.detailDraft ? { ...raw, state: "draft" } : raw);
          if (pathname === `${api}/${raw.id}/pdf`) {
            if (options.pdfStatus) return new Response(null, { status: options.pdfStatus });
            return new Response(pdf, { headers: { "content-type": "application/pdf", "content-disposition": 'attachment; filename="Original.pdf"' } });
          }
        }
        throw new Error(`Unerwarteter API-Aufruf: ${pathname}`);
      }) as typeof fetch,
    });
    const progress: LexofficeImportProgress = {
      phase: "belege",
      contacts: 0,
      contactsLinked: 0,
      listed: 0,
      imported: 0,
      skipped: 0,
      files: 0,
      failed: [],
    };
    const { importPapierkramEstimates } = await import("./papierkram-angebote.ts");
    await importPapierkramEstimates("test-user", importId, domain, client, progress, signal, async () => {});
    return { progress, requests };
  }

  it("archiviert das Original mit kontaktbezogenen Belegdaten und PDF und lässt Entwürfe aus", async () => {
    const raw = estimate(1200001);
    const { progress, requests } = await run([raw, estimate(1200002), estimate(1200003)], { listDraft: 1200002, detailDraft: 1200003 });
    expect(requests).toEqual([api, `${api}/1200001`, `${api}/1200001/pdf`, `${api}/1200003`]);
    expect(progress.failed).toEqual([]);
    expect(progress.papierkramEstimates).toEqual({ imported: 1, known: 0, withoutPdf: 0, pdfNachgeholt: 0 });
    expect(progress).toMatchObject({ listed: 0, imported: 0 });

    const rows = await sql`select d.id, d.raw, d.net, d.tax, d.gross, d.currency, c.name as linked_contact from legacy_order_documents d
      left join contacts c on c.id = d.contact_id where d.external_id like 'papierkram/muster/estimate/120000%'`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ raw, net: 505035, tax: 95957, gross: 600992, currency: "EUR", linked_contact: "Firma in Haben" });
    const { orderDocumentDetail, orderDocumentFile } = await import("./orders.ts");
    const detail = await orderDocumentDetail(rows[0]!.id as string);
    expect(detail?.document).toMatchObject({
      sourceName: "Papierkram",
      kind: "AN",
      number: raw.estimate_no,
      date: raw.document_date,
      status: "sent",
      contactName: "Firma am Beleg",
      positions: [{ name: "Konzept", quantity: "3", price: "117.45", taxRate: "19%", text: "Erstentwurf" }],
    });
    expect(detail?.files).toEqual([expect.objectContaining({ origin: "papierkram", filename: "Original.pdf" })]);
    const file = await orderDocumentFile(detail!.files[0]!.id);
    expect(new TextDecoder().decode(file?.bytes)).toBe(pdf);
    expect((await run([raw])).requests).toEqual([api]);

    const { orderFiles } = await import("./export-legacy.ts");
    const problems: string[] = [];
    const paths: string[] = [];
    for await (const file of orderFiles(2026, problems)) paths.push(file.path);
    expect(paths).toContain("papierkram/auftraege.csv");
    expect(paths).toContainEqual(expect.stringMatching(/^papierkram\/auftraege\/2026-10-16_X-5439-1200001_.+\/quelle\.json$/));
    expect(problems).toEqual([]);
  });

  it("holt ein späteres PDF nach, ohne Angebotsdaten zu überschreiben", async () => {
    const raw = estimate(1200010);
    const first = await run([raw], { pdfStatus: 404 });
    expect(first.progress.papierkramEstimates).toEqual({ imported: 1, known: 0, withoutPdf: 1, pdfNachgeholt: 0 });
    const retry = await run([{ ...raw, state: "accepted" }]);
    expect(retry.progress.papierkramEstimates).toEqual({ imported: 0, known: 1, withoutPdf: 0, pdfNachgeholt: 1 });
    expect(retry.requests).toEqual([api, `${api}/1200010`, `${api}/1200010/pdf`]);

    const rows = await sql`select d.raw, d.status, f.origin from legacy_order_documents d
      join legacy_order_files f on f.order_id = d.id where d.external_id = 'papierkram/muster/estimate/1200010'`;
    expect(rows).toEqual([{ raw, status: "sent", origin: "papierkram" }]);
    expect((await run([raw])).requests).toEqual([api]);
  });

  it("fordert nach einer Änderung am Angebot eine Prüfung und lädt kein PDF", async () => {
    const raw = estimate(1200011);
    await run([raw], { pdfStatus: 404 });
    const retry = await run([{ ...raw, total_gross: 6009.91 }]);
    expect(retry.requests).toEqual([api, `${api}/1200011`]);
    expect(retry.progress.failed).toEqual([expect.objectContaining({ number: raw.estimate_no, message: expect.stringContaining("nach Prüfung") })]);
  });

  it("reicht das erschöpfte API-Kontingent an den Abruf weiter", async () => {
    await expect(run([estimate(1200012)], { pdfStatus: 429 })).rejects.toMatchObject({ status: 429 });
  });
});
