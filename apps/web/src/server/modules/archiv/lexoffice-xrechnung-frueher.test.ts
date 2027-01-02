import { readFileSync } from "node:fs";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/* Nachladen des XML früherer Belege (#4515): Dateistand, Netzfehler, mehrere Anhänge, Zählung. Alle Daten erfunden. */
const packages = (path: string) => new URL(`../../../../../../packages/${path}`, import.meta.url);
const VOUCHER = JSON.parse(readFileSync(packages("import/test-fixtures/lexoffice/voucher-gross.json"), "utf8"));
const UBL = readFileSync(packages("dokumente/test-fixtures/e-rechnung/abschlag-xrechnung-ubl.xml"), "utf8");
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const pdf = (name: string) => new Response(`%PDF-1.4\n% ${name}\n%%EOF\n`, { headers: { "content-type": "application/pdf" } });
const xml = (name: string) => new Response(`${UBL}<!-- ${name} -->`, { headers: { "content-type": "application/xml" } });
/** Name mit einem Zeichen, das Postgres nicht speichert */
const xmlMitNullbyte = (name: string) =>
  new Response(`${UBL}<!-- ${name} -->`, {
    headers: { "content-type": "application/xml", "content-disposition": "attachment; filename*=UTF-8''re%00chnung.xml" },
  });
const actor = "test-user";

describe.skipIf(!testDatabaseUrl)("Lexware Office: XML früherer Belege nachladen (Postgres)", () => {
  let lex: typeof import("./lexoffice.ts");
  let archive: typeof import("./index.ts");
  let sql: postgres.Sql;
  let files: string[] = [];
  let asked: string[] = [];
  let onOrders: () => unknown = () => {};
  let answer: (file: string, accept: string) => Response = (file) => pdf(file);

  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v1/, "");
    const accept = new Headers(init?.headers).get("accept") ?? "";
    if (path === "/profile") return json({ organizationId: "o", companyName: "Testfirma" });
    if (path === "/posting-categories") return json([]);
    if (path === "/articles" || path === "/contacts" || path === "/recurring-templates") return json({ content: [], last: true });
    if (path === "/voucherlist") {
      if (url.searchParams.get("voucherType")!.includes("quotation")) {
        await onOrders();
        return json({ content: [], last: true });
      }
      const list = [{ id: VOUCHER.id, voucherType: "purchaseinvoice", voucherStatus: "paid", voucherNumber: "4711" }];
      return json({ content: url.searchParams.get("archived") === "true" ? [] : list, last: true });
    }
    if (path === `/vouchers/${VOUCHER.id}`) return json({ ...VOUCHER, files });
    if (path.startsWith("/files/")) {
      const file = path.slice("/files/".length);
      if (accept === "application/xml") asked.push(file);
      return answer(file, accept);
    }
    return json({ message: "not found" }, 404);
  }) as typeof fetch;

  /** Früherer Lauf: Er bekam nur die PDF-Ansicht, nach dem XML hat noch niemand gefragt */
  const frueher = async (names: string[], alt: typeof answer = (file) => pdf(file)) => {
    files = names;
    answer = (file, accept) => (accept === "application/xml" ? json({}, 404) : alt(file, accept));
    await lex.startImport(actor, { wait: true });
    await sql`update lexoffice_imports set progress = progress - 'xmlGefragt'`;
    asked = [];
  };
  const lauf = async () => {
    await lex.startImport(actor, { wait: true });
    return (await lex.latestImport())!;
  };
  const detail = async () => {
    const [row] = await sql`select id from lexoffice_vouchers where lexoffice_id = ${VOUCHER.id}`;
    return (await archive.legacyVoucherDetail(row!.id))!;
  };

  beforeAll(async () => {
    sql = await setupTestDb();
    lex = await import("./lexoffice.ts");
    archive = await import("./index.ts");
    const { LexofficeClient } = await import("@haben/import");
    lex.setLexofficeClientFactory((o) => new LexofficeClient({ ...o, fetch: fetchFn, minIntervalMs: 0, maxRetries: 0, sleep: async () => {} }));
  }, 60_000);
  beforeEach(async () => {
    await sql?.end();
    sql = await setupTestDb();
    onOrders = () => {};
    await lex.saveApiKey(actor, "schluessel-1234567890-abcdefghij");
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });

  it("lässt einen Beleg offen, dem neben dem nachgeladenen XML noch ein Anhang fehlt", async () => {
    await frueher(["a", "b"], (file) => (file === "b" ? json({}, 500) : pdf(file)));
    expect((await detail()).fileState.status).toBe("abruf_fehlgeschlagen");
    answer = (file, accept) => (file === "b" ? json({}, accept === "application/xml" ? 404 : 500) : accept === "application/xml" ? xml(file) : pdf(file));
    await lauf();
    expect((await detail()).fileState.status).toBe("abruf_fehlgeschlagen");
    await lauf();
    expect((await detail()).fileState.status).toBe("abruf_fehlgeschlagen");
  });

  /** b kam nie und wurde in Lexware Office durch c ersetzt; c ist da, nach dem XML hat noch niemand gefragt */
  const ersetzt = async () => {
    await frueher(["a", "b"], (file) => (file === "b" ? json({}, 500) : pdf(file)));
    await frueher(["a", "c"]);
    expect((await detail()).fileState.status).toBe("vollstaendig");
  };

  it("das nachgeladene XML öffnet einen Anhang nicht wieder, der in Lexware Office ersetzt wurde", async () => {
    await ersetzt();
    answer = (file, accept) => (accept === "application/xml" && file === "a" ? xml(file) : accept === "application/xml" ? json({}, 404) : pdf(file));
    expect((await lauf()).progress).toMatchObject({ nachgeladen: 1, files: 1 });
    expect((await detail()).fileState.status).toBe("vollstaendig");
  });

  it("nimmt das XML von Hand an, auch wenn früher ein inzwischen ersetzter Anhang fehlte", async () => {
    await ersetzt();
    const [row] = await sql`select id, number from lexoffice_vouchers where lexoffice_id = ${VOUCHER.id}`;
    const bytes = new TextEncoder().encode(UBL.replace("<cbc:ID>2026-034</cbc:ID>", `<cbc:ID>${row!.number}</cbc:ID>`));
    await archive.attachLexofficeXml(actor, row!.id, { filename: "x.xml", bytes });
    expect((await detail()).fileState).toMatchObject({ status: "vollstaendig", canAttachXml: false });
  });

  it("lädt ein XML nach, dessen Dateiname ein Zeichen trägt, das Postgres nicht speichert", async () => {
    await frueher(["a"]);
    answer = (file, accept) => (accept === "application/xml" ? xmlMitNullbyte(file) : pdf(file));
    expect((await lauf()).progress).toMatchObject({ nachgeladen: 1, failed: [] });
    expect((await detail()).files.map((f) => f.filename)).toContain("rechnung.xml");
  });

  it("ein Netzfehler bei der Frage nach einem XML beendet nicht den ganzen Lauf", async () => {
    await frueher(["a"]);
    answer = () => {
      throw new TypeError("fetch failed");
    };
    let orders = 0;
    onOrders = () => (orders += 1);
    const run = await lauf();
    expect({ status: run.status, orders: orders > 0, failed: run.progress.failed.length }).toEqual({ status: "fertig", orders: true, failed: 1 });
  });

  it("fragt den zweiten Anhang nach einem Fehler erneut, auch wenn der erste sein XML schon hat", async () => {
    await frueher(["a", "b"]);
    answer = (file, accept) => (accept !== "application/xml" ? pdf(file) : file === "b" ? json({}, 500) : xml(file));
    expect((await lauf()).progress.failed).toHaveLength(1);
    answer = (file, accept) => (accept === "application/xml" ? xml(file) : pdf(file));
    await lauf();
    const rows = await sql`select lexoffice_file_id as id from lexoffice_voucher_files where mime_type = 'application/xml' order by 1`;
    expect(rows.map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("zählt einen Beleg mit zwei nachgeladenen XML einmal", async () => {
    await frueher(["a", "b"]);
    answer = (file, accept) => (accept === "application/xml" ? xml(file) : pdf(file));
    // Der Beleg zählt nur als nachgeladen, nicht zusätzlich als schon vorhanden: „übernommen“ bleibt bei „gefunden“ (#4639)
    expect((await lauf()).progress).toMatchObject({ listed: 1, imported: 0, skipped: 0, nachgeladen: 1, files: 2 });
  });

  it("zählt einen Beleg nicht doppelt, wenn ein Anhang nur als XML kommt und ein anderer sein XML bekommt", async () => {
    await frueher(["a", "b"], (file) => (file === "b" ? json({}, 500) : pdf(file)));
    // b liefert jetzt sein XML, die PDF-Ansicht dazu scheitert; a hat zusätzlich ein XML
    answer = (file, accept) => (file === "b" && accept === "application/pdf" ? json({}, 500) : xml(file));
    expect((await lauf()).progress).toMatchObject({ listed: 1, imported: 0, skipped: 0, nachgeladen: 1 });
  });

  it("kennzeichnet nur das XML als nachgeladen, nicht das PDF aus dem ersten Lauf", async () => {
    await frueher(["a"]);
    answer = (file, accept) => (accept === "application/xml" ? xml(file) : pdf(file));
    await lauf();
    expect((await detail()).files.map((f) => ({ mime: f.mimeType, nachgeladen: f.reloadedAt !== null }))).toEqual([
      { mime: "application/pdf", nachgeladen: false },
      { mime: "application/xml", nachgeladen: true },
    ]);
  });

  it("fragt nicht noch einmal, wenn der Lauf erst nach der Frage abbricht", async () => {
    await frueher(["a"]);
    onOrders = async () => {
      const [row] = await sql`select id from lexoffice_imports where status = 'laeuft'`;
      lex.cancelImport(row!.id);
    };
    const { status } = await lauf();
    onOrders = () => {};
    await lauf();
    expect({ status, asked }).toEqual({ status: "abgebrochen", asked: ["a"] });
  });

  it.each(["dasselbe", "ein anderes"])("hält %s PDF als Antwort auf die Frage nach dem XML nicht für das XML", async (welches) => {
    await frueher(["a"]);
    const { fileState } = await detail();
    answer = (file) => pdf(welches === "dasselbe" ? file : "b");
    const { progress } = await lauf();
    const danach = await detail();
    expect({ nachgeladen: progress.nachgeladen ?? 0, dateien: danach.files.map((f) => f.mimeType), verlauf: danach.fileState.history }).toEqual({
      nachgeladen: 0,
      dateien: ["application/pdf"],
      verlauf: fileState.history,
    });
  });

  it("fragt nach einem Fehler erneut, danach nicht mehr", async () => {
    await frueher(["a"]);
    answer = (file, accept) => (accept === "application/xml" ? json({}, 500) : pdf(file));
    await lauf();
    answer = (file, accept) => (accept === "application/xml" ? json({}, 404) : pdf(file));
    await lauf();
    await lauf();
    expect(asked).toEqual(["a", "a"]);
  });

  it("nennt am XML den Lauf, der es brachte, auch wenn das PDF schon früher nachgeladen wurde", async () => {
    await frueher(["a"], () => json({}, 500));
    // Zweiter Lauf der alten Fassung: nur das PDF kam nach, nach dem XML hat niemand gefragt
    answer = (file, accept) => (accept === "application/xml" ? json({}, 404) : pdf(file));
    await lauf();
    await sql`update lexoffice_imports set progress = progress - 'xmlGefragt'`;
    await new Promise((r) => setTimeout(r, 50));
    const vorher = new Date();
    answer = (file, accept) => (accept === "application/xml" ? xml(file) : pdf(file));
    await lauf();
    const file = (await detail()).files.find((f) => f.mimeType.endsWith("xml"))!;
    expect(file.reloadedAt!.getTime()).toBeGreaterThanOrEqual(vorher.getTime());
  });

  it("XML aus Lauf 2 bleibt als nachgeladen gekennzeichnet, wenn seine PDF-Ansicht erst in Lauf 3 kommt", async () => {
    await frueher(["a"], () => json({}, 500));
    answer = (file, accept) => (accept === "application/pdf" ? json({}, 500) : xml(file));
    await lauf();
    answer = (file, accept) => (accept === "application/pdf" ? pdf(file) : xml(file));
    await lauf();
    expect((await detail()).files.map((f) => [f.mimeType, f.reloadedAt !== null])).toEqual([
      ["application/xml", true],
      ["application/pdf", true],
    ]);
  });

  it("Nachreichen von Hand verklemmt sich nicht mit einem Abruf derselben Kette", async () => {
    await frueher(["a"]);
    const [row] = await sql`select id, import_id from lexoffice_vouchers where lexoffice_id = ${VOUCHER.id}`;
    const { attachLexofficeXml } = await import("./lexoffice-xrechnung.ts");
    let los = () => {};
    const begonnen = new Promise<void>((r) => (los = r));
    const [z] =
      await sql`insert into lexoffice_vouchers (lexoffice_id, import_id, type, direction, number, date, status, contact_name, net, tax, gross, taxes, categories, raw)
      select 'zweiter', import_id, type, direction, number, date, status, contact_name, net, tax, gross, taxes, categories, raw from lexoffice_vouchers where id = ${row!.id} returning id`;
    const stand = (tx: postgres.TransactionSql, id: string) =>
      tx`insert into legacy_file_states (voucher_id, import_id, state, role, message, created_by) values (${id}, ${row!.import_id}, 'kein_anhang', 'xml', 'x', 'test-user')`;
    const abruf = sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test-user', true)`;
      await stand(tx, z!.id);
      los();
      await new Promise((r) => setTimeout(r, 500));
      await stand(tx, row!.id);
    });
    await begonnen;
    const r = await Promise.allSettled([
      abruf,
      attachLexofficeXml(actor, row!.id, { filename: "x.xml", bytes: new TextEncoder().encode(UBL.replace(/(<cbc:ID>)[^<]*/, `$1${VOUCHER.voucherNumber}`)) }),
    ]);
    const fehler = r.flatMap((x) => (x.status === "rejected" ? [String((x.reason as Error).cause ?? x.reason)] : []));
    expect(fehler).toEqual([]);
  });
});
