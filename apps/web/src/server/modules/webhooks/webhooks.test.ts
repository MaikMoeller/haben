import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { signatur } from "./signatur.ts";
import { empfaengerStarten, type Empfaenger } from "./test-empfaenger.ts";

/** Outbox und Zusteller der Webhooks gegen einen nachgebauten Empfänger über echtes HTTP */
describe.skipIf(!testDatabaseUrl)("Webhooks: melden und zustellen (Postgres)", () => {
  let webhooks: typeof import("./index.ts");
  let withActor: typeof import("../../db/actor.ts").withActor;
  let db: typeof import("../../db/index.ts");
  let sql: postgres.Sql;
  let empfaenger: Empfaenger;
  const actor = "test-user";
  const objekt = "11111111-1111-4111-8111-111111111111";

  const melden = (type: Parameters<typeof webhooks.melden>[1] = "rechnung.festgeschrieben") => withActor(actor, (tx) => webhooks.melden(tx, type, objekt));

  /** API-Token, das einen Tag gilt; gezählt wird es erst mit einem Inhaber als Verantwortlichem */
  async function tokenAnlegen(): Promise<string> {
    const [token] = await db.db
      .insert(db.schema.mcpTokens)
      .values({
        name: "n8n",
        createdBy: actor,
        responsibleId: actor,
        tokenHash: crypto.randomUUID(),
        prefix: "p",
        scopes: ["webhooks:verwalten"],
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      .returning({ id: db.schema.mcpTokens.id });
    return token!.id;
  }

  const zustellungen = () => sql`select status, attempts, http_status, error, next_attempt_at > now() as spaeter from webhook_deliveries order by occurred_at`;

  beforeAll(async () => {
    sql = await setupTestDb();
    process.env.HABEN_SCHEDULER = "off";
    webhooks = await import("./index.ts");
    webhooks.setAnstossenForTests(false);
    ({ withActor } = await import("../../db/actor.ts"));
    db = await import("../../db/index.ts");
    empfaenger = await empfaengerStarten();
  });

  afterAll(async () => {
    await empfaenger.close();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate webhook_deliveries, webhooks, mcp_tokens, company cascade`;
    await sql`insert into company (id, name, mcp_enabled) values (1, 'Testfirma', true)`;
    empfaenger.received.length = 0;
    empfaenger.queue.length = 0;
    empfaenger.status = 200;
    empfaenger.beimEmpfang = undefined;
  });

  it("stellt ein gemeldetes Ereignis signiert nach Standard Webhooks zu", async () => {
    const { webhook, secret } = await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
    expect(webhook.enabled).toBe(true);
    await melden();
    expect(await webhooks.zustellen()).toEqual({ zugestellt: 1, fehler: 0 });

    const [empfangen] = empfaenger.received;
    const { "webhook-id": id, "webhook-timestamp": zeit, "webhook-signature": sig } = empfangen!.headers;
    expect(sig).toBe(signatur(secret, String(id), Number(zeit), empfangen!.body));
    expect(Math.abs(Number(zeit) - Date.now() / 1000)).toBeLessThan(60);
    expect(JSON.parse(empfangen!.body)).toEqual({
      type: "rechnung.festgeschrieben",
      timestamp: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      data: { id: objekt, url: `http://localhost:3000/api/v1/rechnungen/${objekt}` },
    });
    expect(await zustellungen()).toEqual([expect.objectContaining({ status: "zugestellt", attempts: 1, http_status: 200 })]);
    // Ein zweiter Lauf sendet nichts doppelt
    expect(await webhooks.zustellen()).toEqual({ zugestellt: 0, fehler: 0 });
  });

  it("meldet nur an Webhooks, die die Art abonniert haben und aktiv sind", async () => {
    await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["beleg.hochgeladen"] });
    const { webhook: pausiert } = await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
    await webhooks.setWebhookEnabled(actor, pausiert.id, false);
    await melden();
    expect(await zustellungen()).toHaveLength(0);
  });

  it("stellt einer Kopie unter anderer Adresse nichts zu, bis der Inhaber den Webhook dort fortsetzt", async () => {
    const { webhook } = await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
    await melden();
    // Wie eine Testinstanz aus dem Backup: dieselben Zeilen, Haben läuft aber unter einer anderen Adresse
    await sql`update webhooks set haben_url = 'https://haben.example.de'`;
    expect(await webhooks.zustellen()).toEqual({ zugestellt: 0, fehler: 0 });
    await melden();
    expect(await zustellungen()).toHaveLength(1);
    expect((await webhooks.listWebhooks()).map((w) => [w.zustellbar, w.andereAdresse])).toEqual([[false, true]]);
    // Auch kein Testereignis: es trüge die gültige Signatur des Webhooks an den Empfänger der Produktivinstanz
    expect(await webhooks.testWebhook(webhook.id)).toMatchObject({ ok: false, httpStatus: null });
    expect(empfaenger.received).toHaveLength(0);

    await webhooks.setWebhookEnabled(actor, webhook.id, true);
    expect((await webhooks.listWebhooks()).map((w) => [w.zustellbar, w.andereAdresse])).toEqual([[true, false]]);
    expect(await webhooks.zustellen()).toEqual({ zugestellt: 1, fehler: 0 });
  });

  it("begrenzt die Webhooks je Token, auch bei gleichzeitigem Anlegen; ein volles Token sperrt die anderen nicht", async () => {
    const tokenId = await tokenAnlegen();
    const eingabe = { url: empfaenger.url, events: ["rechnung.festgeschrieben" as const] };
    const versuche = await Promise.allSettled(Array.from({ length: 60 }, () => webhooks.createWebhook(actor, eingabe, tokenId)));
    expect(versuche.filter((v) => v.status === "fulfilled")).toHaveLength(50);
    expect(versuche.find((v) => v.status === "rejected")).toMatchObject({ reason: expect.objectContaining({ message: "Höchstens 50 Webhooks je Token." }) });
    // Ein anderes Token und die Einstellungen legen weiter an
    await expect(webhooks.createWebhook(actor, eingabe, await tokenAnlegen())).resolves.toBeTruthy();
    await expect(webhooks.createWebhook(actor, eingabe)).resolves.toBeTruthy();
  });

  it("meldet nichts, solange der Zugang für die API ausgeschaltet ist", async () => {
    await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
    await sql`update company set mcp_enabled = false`;
    await melden();
    expect(await zustellungen()).toHaveLength(0);
  });

  it("verwirft das Ereignis, wenn die Aktion zurückrollt", async () => {
    await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
    await expect(
      withActor(actor, async (tx) => {
        await webhooks.melden(tx, "rechnung.festgeschrieben", objekt);
        throw new Error("Aktion scheitert");
      }),
    ).rejects.toThrow("Aktion scheitert");
    expect(await zustellungen()).toHaveLength(0);
  });

  it("wiederholt nach einem Fehler später und gibt nach dem letzten Versuch auf", async () => {
    await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
    empfaenger.status = 500;
    await melden();
    expect(await webhooks.zustellen()).toEqual({ zugestellt: 0, fehler: 1 });
    expect(await zustellungen()).toEqual([expect.objectContaining({ status: "offen", attempts: 1, http_status: 500, error: "HTTP 500", spaeter: true })]);
    // Noch nicht fällig: der Lauf lässt die Zeile liegen
    expect(await webhooks.zustellen()).toEqual({ zugestellt: 0, fehler: 0 });

    await sql`update webhook_deliveries set attempts = 7, next_attempt_at = now()`;
    await webhooks.zustellen();
    expect(await zustellungen()).toEqual([expect.objectContaining({ status: "aufgegeben", attempts: 8 })]);

    // „Erneut senden“ holt die aufgegebene Zustellung zurück
    empfaenger.status = 200;
    const [webhook] = await sql`select id from webhooks`;
    expect(await webhooks.retryWebhook(actor, webhook!.id)).toBe(1);
    await webhooks.zustellen();
    expect(await zustellungen()).toEqual([expect.objectContaining({ status: "zugestellt", attempts: 1 })]);
  });

  it("pausiert den Webhook bei 410 Gone", async () => {
    const { webhook } = await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
    empfaenger.status = 410;
    await melden();
    await webhooks.zustellen();
    expect(await zustellungen()).toEqual([expect.objectContaining({ status: "aufgegeben", http_status: 410 })]);
    expect((await webhooks.getWebhook(webhook.id))?.enabled).toBe(false);
  });

  it("pausiert bei 410 ohne Verklemmung, auch wenn jemand den Webhook im selben Moment löscht", async () => {
    const { webhook } = await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
    empfaenger.status = 410;
    await melden();
    // Der Trigger dehnt die Zeit zwischen den Änderungen von ergebnisSpeichern, damit das Löschen dazwischen fällt
    await sql`create function test_warten() returns trigger language plpgsql as $$ begin perform pg_sleep(1); return new; end $$`;
    await sql`create trigger test_warten after update on webhook_deliveries for each row when (new.status = 'aufgegeben') execute function test_warten()`;
    await sql`create trigger test_warten before update on webhooks for each row execute function test_warten()`;
    try {
      const zustellen = webhooks.zustellen();
      await new Promise((resolve) => setTimeout(resolve, 400));
      const ergebnisse = await Promise.allSettled([zustellen, webhooks.deleteWebhook(actor, webhook.id)]);
      expect(ergebnisse.map((e) => e.status)).toEqual(["fulfilled", "fulfilled"]);
    } finally {
      await sql`drop trigger test_warten on webhook_deliveries`;
      await sql`drop trigger test_warten on webhooks`;
      await sql`drop function test_warten`;
    }
  });

  it("pausieren und löschen im selben Moment verklemmen sich nicht", async () => {
    const { webhook } = await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
    // Der Trigger hält die Webhook-Zeile, bevor der Audit-Trigger die Hash-Kette nimmt; das Löschen fällt dazwischen
    await sql`create function test_warten() returns trigger language plpgsql as $$ begin perform pg_sleep(1); return new; end $$`;
    await sql`create trigger test_warten before update on webhooks for each row execute function test_warten()`;
    try {
      const pausieren = webhooks.setWebhookEnabled(actor, webhook.id, false);
      await new Promise((resolve) => setTimeout(resolve, 400));
      const ergebnisse = await Promise.allSettled([pausieren, webhooks.deleteWebhook(actor, webhook.id)]);
      expect(ergebnisse.map((e) => e.status)).toEqual(["fulfilled", "fulfilled"]);
    } finally {
      await sql`drop trigger test_warten on webhooks`;
      await sql`drop function test_warten`;
    }
  });

  it("begrenzt die Webhooks aus den Einstellungen auf 50; Webhooks eines Tokens zählen dort nicht mit", async () => {
    const tokenId = await tokenAnlegen();
    const eingabe = { url: empfaenger.url, events: ["rechnung.festgeschrieben" as const] };
    await webhooks.createWebhook(actor, eingabe, tokenId);
    for (let i = 0; i < 50; i++) await webhooks.createWebhook(actor, eingabe);
    await expect(webhooks.createWebhook(actor, eingabe)).rejects.toThrow("Höchstens 50 Webhooks aus den Einstellungen.");
    await expect(webhooks.createWebhook(actor, eingabe, tokenId)).resolves.toBeTruthy();
  });

  it("folgt keiner Weiterleitung und meldet einen nicht erreichbaren Empfänger", async () => {
    await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
    await webhooks.createWebhook(actor, { url: "http://127.0.0.1:1/zu", events: ["rechnung.festgeschrieben"] });
    empfaenger.status = 302;
    await melden();
    expect(await webhooks.zustellen()).toEqual({ zugestellt: 0, fehler: 2 });
    const fehler = (await zustellungen()).map((z) => z.error).sort();
    expect(fehler[0]).toMatch(/^Nicht erreichbar/);
    expect(fehler[1]).toMatch(/^Weiterleitung \(HTTP 302\)/);
  });

  it("lässt eine von einem anderen Zusteller übernommene Zeile liegen, bis die Übernahme abläuft", async () => {
    const { webhook } = await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
    // Direkt als übernommen angelegt: melden stößt nach 300 ms einen Lauf an, der unter Last vor dem Test zustellen könnte
    await sql`insert into webhook_deliveries (webhook_id, event_id, type, object_id, occurred_at, claimed_until)
      values (${webhook.id}, gen_random_uuid(), 'rechnung.festgeschrieben', ${objekt}, now(), now() + interval '5 minutes')`;
    expect(await webhooks.zustellen()).toEqual({ zugestellt: 0, fehler: 0 });
    await sql`update webhook_deliveries set claimed_until = now() - interval '1 second'`;
    expect(await webhooks.zustellen()).toEqual({ zugestellt: 1, fehler: 0 });
  });

  it.each([
    ["widerrufen", "revoked_at"],
    ["abgelaufen", "expires_at"],
    ["ohne Zugang mehr", "access_expires_at"],
  ])("meldet und stellt nicht mehr zu, wenn das Token des Webhooks %s ist", async (_, spalte) => {
    const tokenId = await tokenAnlegen();
    // Ein Token gilt nur mit einem Inhaber als Verantwortlichem, wie bei der API
    await sql`insert into "user"(id, name, email, role) values (${actor}, 'Inhaber', 'test-user@example.de', 'inhaber') on conflict (id) do update set role = 'inhaber', locked_at = null`;
    await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] }, tokenId);
    await melden();
    expect(await zustellungen()).toHaveLength(1);
    await sql`update mcp_tokens set ${sql(spalte)} = now() - interval '1 second'`;
    await melden();
    expect(await zustellungen()).toHaveLength(1);
    // Auch was vor dem Widerruf vorgemerkt war, geht nicht mehr hinaus
    expect(await webhooks.zustellen()).toEqual({ zugestellt: 0, fehler: 0 });
    expect(empfaenger.received).toHaveLength(0);
  });

  it("stellt Vorgemerktes nicht zu, solange der Zugang für die API ausgeschaltet ist", async () => {
    await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
    await melden();
    await sql`update company set mcp_enabled = false`;
    expect(await webhooks.zustellen()).toEqual({ zugestellt: 0, fehler: 0 });
    await sql`update company set mcp_enabled = true`;
    expect(await webhooks.zustellen()).toEqual({ zugestellt: 1, fehler: 0 });
  });

  it("sendet nach 410 Gone auch aus demselben Lauf nichts mehr an den Webhook", async () => {
    await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
    empfaenger.queue.push(410);
    await melden();
    await melden();
    await webhooks.zustellen();
    expect(empfaenger.received).toHaveLength(1);
    expect((await zustellungen()).map((z) => z.status)).toEqual(["aufgegeben", "offen"]);
  });

  it("sendet Ereignisse aus derselben Millisekunde in der Reihenfolge, in der sie gemeldet wurden", async () => {
    await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["kontakt.angelegt", "kontakt.geaendert"] });
    // Viele Meldungen, damit einige in dieselbe Millisekunde fallen
    const art = (i: number) => (i % 2 === 0 ? "kontakt.angelegt" : "kontakt.geaendert");
    await withActor(actor, async (tx) => {
      for (let i = 0; i < 200; i++) await webhooks.melden(tx, art(i), objekt);
    });
    while ((await webhooks.zustellen()).zugestellt > 0);
    expect(empfaenger.received.map((e) => (JSON.parse(e.body) as { type: string }).type)).toEqual(Array.from({ length: 200 }, (_, i) => art(i)));
  });

  it("protokolliert Anlegen und Löschen im Audit-Log, das Secret nicht", async () => {
    const { webhook, secret } = await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["kontakt.angelegt"], description: "n8n" });
    expect(await webhooks.deleteWebhook(actor, webhook.id)).toBe(true);
    const eintraege =
      await sql`select action, actor, coalesce(new_value, old_value)::text as daten from audit_log where table_name = 'webhooks' and row_id = ${webhook.id} order by seq`;
    expect(eintraege.map((e) => [e.action, e.actor])).toEqual([
      ["INSERT", actor],
      ["DELETE", actor],
    ]);
    for (const e of eintraege) {
      expect(e.daten).not.toContain(secret.slice(6));
      expect(e.daten).not.toContain("ciphertext");
    }
  });

  it("löscht Zustellungen nach 30 Tagen, auch liegengebliebene offene", async () => {
    await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
    await melden();
    await melden();
    await melden();
    await sql`update webhook_deliveries set occurred_at = now() - interval '31 days' where id <> (select id from webhook_deliveries order by occurred_at desc limit 1)`;
    await sql`update webhook_deliveries set status = 'zugestellt' where id = (select id from webhook_deliveries order by occurred_at limit 1)`;
    expect(await webhooks.aufraeumen()).toBe(2);
    // Nur die junge bleibt; ihr Status hängt davon ab, ob der Anstoß nach melden() schon zugestellt hat
    expect(await zustellungen()).toHaveLength(1);
  });

  it("lässt beim Aufräumen eine alte Zustellung liegen, die ein Zusteller gerade übernommen hat", async () => {
    await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
    await melden();
    await sql`update webhook_deliveries set occurred_at = now() - interval '31 days', claimed_until = now() + interval '5 minutes'`;
    expect(await webhooks.aufraeumen()).toBe(0);
  });

  it("kennt aufgegebene Zustellungen eines Webhooks auch hinter den letzten 50 im Protokoll", async () => {
    const { webhook } = await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
    await melden();
    await sql`update webhook_deliveries set status = 'aufgegeben', occurred_at = now() - interval '1 day'`;
    for (const _ of Array.from({ length: 50 })) await melden();
    expect((await webhooks.webhookLog()).some((z) => z.status === "aufgegeben")).toBe(false);
    expect(await webhooks.mitAufgegebenen()).toEqual([webhook.id]);
  });
  it("löscht einen Webhook, während eine Aktion ihr Ereignis meldet, ohne Deadlock", async () => {
    const { webhook } = await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
    let loeschen: Promise<boolean> | undefined;
    await withActor(actor, async (tx) => {
      // Eine protokollierte Änderung hält die Sperre der Audit-Kette bis zum Commit, wie Buchen oder Festschreiben
      await tx.update(db.schema.company).set({ name: "Testfirma 2" });
      loeschen = webhooks.deleteWebhook(actor, webhook.id);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await webhooks.melden(tx, "rechnung.festgeschrieben", objekt);
    });
    expect(await loeschen).toBe(true);
  });

  it("löscht einen Webhook ohne Deadlock, wenn eine Aktion meldet, bevor sie etwas Protokolliertes schreibt", async () => {
    const { webhook } = await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
    let loeschen: Promise<boolean> | undefined;
    await withActor(actor, async (tx) => {
      // Wie der Mailversand: erst melden, danach die protokollierte Zeile
      await webhooks.melden(tx, "rechnung.festgeschrieben", objekt);
      loeschen = webhooks.deleteWebhook(actor, webhook.id);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await tx.update(db.schema.company).set({ name: "Testfirma 2" });
    });
    expect(await loeschen).toBe(true);
  });

  it("hält andere Webhooks nicht auf, wenn ein Empfänger langsam antwortet", async () => {
    const schnell = await empfaengerStarten();
    try {
      empfaenger.beimEmpfang = () => new Promise((resolve) => setTimeout(resolve, 1000));
      await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
      await webhooks.createWebhook(actor, { url: schnell.url, events: ["rechnung.festgeschrieben"] });
      for (const _ of [1, 2, 3]) await melden();
      const start = Date.now();
      let schnellFertig = 0;
      schnell.beimEmpfang = async () => {
        if (schnell.received.length === 3) schnellFertig = Date.now() - start;
      };
      await webhooks.zustellen();
      expect(schnell.received).toHaveLength(3);
      expect(schnellFertig).toBeLessThan(1000);
    } finally {
      await schnell.close();
    }
  });

  it("stellt ein neues Ereignis eines anderen Webhooks zu, während ein langsamer Empfänger noch seinen Lauf hat", async () => {
    const schnell = await empfaengerStarten();
    try {
      empfaenger.beimEmpfang = () => new Promise((resolve) => setTimeout(resolve, 1000));
      await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
      for (const _ of [1, 2, 3]) await melden();
      const langsam = webhooks.zustellen();
      await new Promise((resolve) => setTimeout(resolve, 300));
      await webhooks.createWebhook(actor, { url: schnell.url, events: ["rechnung.storniert"] });
      await melden("rechnung.storniert");
      const start = Date.now();
      expect(await webhooks.zustellen()).toEqual({ zugestellt: 1, fehler: 0 });
      expect(Date.now() - start).toBeLessThan(1000);
      expect(await langsam).toEqual({ zugestellt: 3, fehler: 0 });
      expect(empfaenger.received.map((e) => JSON.parse(e.body).type)).toEqual(Array(3).fill("rechnung.festgeschrieben"));
    } finally {
      await schnell.close();
    }
  });

  it("lässt eine Zustellung einer Art liegen, die erst eine neuere Version kennt", async () => {
    const { webhook } = await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["rechnung.festgeschrieben"] });
    await sql`insert into webhook_deliveries (webhook_id, event_id, type, object_id, occurred_at) values (${webhook.id}, gen_random_uuid(), 'artikel.geaendert', ${objekt}, now())`;
    await melden();
    expect(await webhooks.zustellen()).toEqual({ zugestellt: 1, fehler: 0 });
    expect(await sql`select status, claimed_until from webhook_deliveries where type = 'artikel.geaendert'`).toEqual([
      { status: "offen", claimed_until: null },
    ]);
  });
});
