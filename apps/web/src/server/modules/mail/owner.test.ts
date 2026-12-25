import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import nodemailer from "nodemailer";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ohneTrigger, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { envSchema } from "../../env.ts";
import { setMailTransportForTests, type OutgoingMail } from "./transport.ts";

const smtp = "smtp://test:beispiel%40passwort@127.0.0.1:587";
const from = "haben@betreiber.example";
const owner = "max@firma.example";

it("verlangt eine vollständige, verschlüsselte SMTP-Verbindung und eine einzelne Absenderadresse", () => {
  const values = { ...process.env, HABEN_SYSTEM_SMTP_URL: smtp, HABEN_SYSTEM_MAIL_FROM: from };
  for (const invalid of ["", "https://geheim@test.de", "smtp://host?tls=no", "smtp://host:0", "smtp://test:%@host", "smtps://host/pfad", "smtp://"]) {
    const result = envSchema.safeParse({ ...values, HABEN_SYSTEM_SMTP_URL: invalid });
    expect(result.success).toBe(false);
    expect(result.error?.message).not.toContain("geheim");
  }
  for (const invalid of [undefined, from + ", " + owner]) expect(envSchema.safeParse({ ...values, HABEN_SYSTEM_MAIL_FROM: invalid }).success).toBe(false);
  expect(envSchema.safeParse({ ...values, HABEN_SYSTEM_SMTP_URL: undefined }).success).toBe(false);
  expect(envSchema.parse({ ...values, HABEN_SYSTEM_SMTP_URL: "smtps://host" }).HABEN_SYSTEM_SMTP_URL).toEqual({ host: "host", port: 465, security: "tls" });
});

describe.skipIf(!testDatabaseUrl)("Systemversand an den Inhaber (Postgres)", () => {
  let sql: postgres.Sql;
  let mail: typeof import("./index.ts");
  const dir = mkdtempSync(join(tmpdir(), "haben-systemversand-"));
  const sent: OutgoingMail[] = [];
  const actor = "max";
  beforeAll(async () => {
    const path = join(dir, "smtp");
    writeFileSync(path, smtp + "\n");
    vi.stubEnv("HABEN_SYSTEM_SMTP_URL", "");
    vi.stubEnv("HABEN_SYSTEM_SMTP_URL_FILE", path);
    vi.stubEnv("HABEN_SYSTEM_MAIL_FROM", from);
    sql = await setupTestDb();
    mail = await import("./index.ts");
    await sql`insert into "user"(id,name,email,role) values ('berater','Berater','berater@firma.example','steuerberatung')`;
    expect(await mail.systemRecipient()).toBeNull();
  }, 30_000);
  beforeEach(async () => {
    sent.length = 0;
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Max', ${owner},'inhaber') on conflict do nothing`;
    setMailTransportForTests((settings) => {
      if ("system" in settings)
        expect(settings.system).toEqual({ host: "127.0.0.1", port: 587, security: "starttls", user: "test", password: "beispiel@passwort" });
      const transport = nodemailer.createTransport({ jsonTransport: true });
      return {
        sendMail: async (message) => {
          sent.push(message);
          return transport.sendMail(message);
        },
      };
    });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
    await sql?.end();
  });

  const eigenerZugang = () =>
    mail.saveMailSettings(actor, {
      host: "smtp.example.com",
      port: 465,
      secure: true,
      username: "max",
      password: "eigen",
      fromAddress: owner,
      reminderTo: "privat@firma.example",
      remindersEnabled: false,
      pruefwertMail: false,
      reminderDays: [],
    });

  it("nimmt keinen Lesezugang und schickt Prüfwert, Fristen und Test-Mail ausschließlich an den lokalen Inhaber", async () => {
    expect(await mail.systemRecipient()).toBe(owner);
    await sql`insert into company(id,name,bundesland) values(1,'Testfirma','BW')`;
    const now = new Date("2026-10-05T07:00:00Z");
    const { runDuePruefwertMail } = await import("../auswertungen/pruefwert-mail.ts");
    const { runDueFristenMails } = await import("../finanzamt/fristen-mail.ts");
    const result = await runDuePruefwertMail(now);
    expect(result?.seq).toBeGreaterThan(0);
    expect(sent[0]?.text).toContain(`Nr. ${result!.seq}`);
    await sql`insert into elster_certificates (filename,ciphertext,valid_until) values ('test.pfx',${Buffer.from("x")},'2026-10-06')`;
    // Während der Berechnung wechselt der Inhaber zum eigenen Zugang und schaltet die Erinnerungen ab.
    const wechsel = async () => {
      await eigenerZugang();
      return null;
    };
    try {
      await expect(runDueFristenMails("2026-10-05", now, wechsel)).rejects.toThrow("geändert");
      expect(sent).toHaveLength(1);
    } finally {
      await mail.deleteMailSettings(actor);
    }
    expect((await runDueFristenMails("2026-10-05", now))?.sent).toBeGreaterThan(0);
    expect((await mail.sendTestMail(actor)).ok).toBe(true);
    expect(sent).toHaveLength(3);
    for (const message of sent) expect(message).toMatchObject({ to: owner, from: { address: from } });
    expect(await mail.mailSettingsSummary()).toBeNull();
    expect(await sql`select * from mail_settings`).toHaveLength(0);
  }, 30_000);
  it("verweigert Belege, fremde Empfänger und Kopien auch bei direktem Aufruf", async () => {
    const base = { kind: "test", to: owner, subject: "Mail", text: "Text", html: "Text" } as const;
    for (const change of [
      { kind: "rechnung" },
      { kind: "mahnung" },
      { kind: "angebot" },
      { to: "kunde@example.org" },
      { cc: "kunde@example.org" },
      { bcc: "kunde@example.org" },
    ] as const)
      await expect(mail.send(actor, { ...base, ...change })).rejects.toThrow("kein E-Mail-Zugang");
    const [invoice] = await sql`insert into invoices (issue_date, due_date, net, tax, gross, pdf)
      values ('2026-01-10', '2026-01-24', 10000, 1900, 11900, ${Buffer.from("%PDF-1.7")}) returning id`;
    await sql`insert into invoice_lines (invoice_id, position, description, quantity, unit, unit_price, tax_rate, net)
      values (${invoice!.id}, 1, 'Beratung', 1000, 'h', 10000, 1900, 10000)`;
    await sql`insert into invoice_taxes (invoice_id, rate, base, tax) values (${invoice!.id}, 1900, 10000, 1900)`;
    await sql`update invoices set status = 'final', number = '2026-001', locked_at = now() where id = ${invoice!.id}`;
    const { sendInvoiceMail } = await import("../rechnungen/invoice-mail.ts");
    await expect(sendInvoiceMail(actor, invoice!.id, { to: "kunde@example.org", subject: "Rechnung", body: "Ihre Rechnung" })).rejects.toThrow(
      "kein E-Mail-Zugang",
    );
    expect(sent).toHaveLength(0);
  });
  it("nimmt den eigenen Zugang samt Empfänger und ausgeschalteten Erinnerungen", async () => {
    await eigenerZugang();
    expect(await mail.loadReminderSettings()).toMatchObject({ remindersEnabled: false, pruefwertMail: false });
    expect((await mail.sendTestMail(actor)).ok).toBe(true);
    expect(sent.at(-1)).toMatchObject({ to: "privat@firma.example", from: { address: owner } });
    await mail.deleteMailSettings(actor);
  });
  it("schreibt auch im Fehlerfall keine Zugangsangaben in das Protokoll", async () => {
    setMailTransportForTests(() => ({
      sendMail: async () => {
        throw new Error(smtp);
      },
    }));
    expect(await mail.sendTestMail(actor)).toMatchObject({ ok: false, error: expect.stringMatching(/Systemversand/) });
    expect(JSON.stringify(await sql`select * from audit_log`)).not.toContain("beispiel");
    expect(JSON.stringify(await sql`select * from mail_log`)).not.toContain("beispiel");
  });
  it("nimmt keinen gesperrten Inhaber als Empfänger des Systemversands (#950)", async () => {
    await ohneTrigger(sql, (tx) => tx`update "user" set locked_at = now() where id = ${actor}`);
    try {
      expect(await mail.systemRecipient()).toBeNull();
      await expect(mail.sendTestMail(actor)).rejects.toThrow("kein E-Mail-Zugang");
      expect(sent).toHaveLength(0);
    } finally {
      await sql`update "user" set locked_at = null where id = ${actor}`;
    }
  });

  it("nennt die tatsächliche Prüfwert-Adresse beim Systemversand in der Verfahrensdokumentation (#950)", async () => {
    const { readInstanzStand } = await import("../verfahrensdoku/index.ts");
    expect((await readInstanzStand()).pruefwertMail).toBe(owner);
  });

  it("verweigert auch am zulässigen Ziel Anhänge im Systemversand (#950)", async () => {
    const attachments = [{ filename: "Beleg.pdf", content: Buffer.from("%PDF-1.7"), contentType: "application/pdf" }];
    await expect(mail.send(actor, { kind: "test", to: owner, subject: "Probe", text: "Text", html: "Text", attachments })).rejects.toThrow(
      "kein E-Mail-Zugang",
    );
    expect(sent).toHaveLength(0);
  });

  it.each(["fristen", "pruefwert"] as const)("beachtet bei %s auch ohne Empfängerwechsel die abgeschaltete Zustellung (#950)", async (kind) => {
    await eigenerZugang();
    try {
      const nachricht = { kind, to: "privat@firma.example", subject: "Probe", text: "Text", html: "Text", systemversand: false };
      await expect(mail.send(actor, nachricht)).rejects.toThrow("geändert");
      expect(sent).toHaveLength(0);
    } finally {
      await mail.deleteMailSettings(actor);
    }
  });

  it("verwendet im SSO-Modus selbst bei vorhandenem lokalen Inhaber keine alte Adresse", async () => {
    const { env } = await import("../../env.ts");
    const config = env();
    vi.spyOn(await import("../../env.ts"), "env").mockReturnValue({ ...config, OIDC_ONLY: true });
    expect(await mail.systemRecipient()).toBeNull();
    vi.restoreAllMocks();
  });
});
