import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { encrypt } from "../../crypto.ts";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import { env } from "../../env.ts";
import { storedGraph } from "../mail/index.ts";
import { normalizeSenders } from "./inbox-absender.ts";
import { IMAP_PRESETS, InboxError } from "./inbox-imap.ts";

/** Einstellungen am Postfach für Belege: Zugang über IMAP oder Microsoft 365, Ordner, Absender und was nach dem Abruf geschieht */

const MANAGED = "Der Zugang zum Belegpostfach steht in der Konfiguration der Instanz.";
const HOST = /^[A-Za-z0-9.-]+$/;
const MAILBOX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Der Name steht in Fehlermeldungen: Ein Zeilenumbruch darin täuschte im Server-Log eine weitere Zeile vor */
const folderName = z
  .string()
  .trim()
  .max(200)
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, "Der Ordnername darf keine Zeilenumbrüche oder anderen Steuerzeichen enthalten");

export const inboxSettingsSchema = z
  .object({
    /** IMAP mit Passwort oder Microsoft 365 über Graph mit dem Zugang aus dem E-Mail-Versand */
    transport: z.enum(["imap", "graph", "instance"]).default("imap"),
    host: z.string().trim().max(253).nullish(),
    port: z.number().int().min(1).max(65535).nullish(),
    secure: z.boolean().nullish(),
    /** Bei IMAP der Benutzername, bei Microsoft 365 die Adresse des Postfachs */
    username: z.string().trim().max(320),
    /** leer: das gespeicherte Passwort behalten */
    password: z.string().max(500).optional(),
    folder: folderName.min(1, "Ordner fehlt").default("INBOX"),
    /** Ordner für Ausgangsrechnungen aus Fremdsystemen; leer: aus */
    outboundFolder: folderName.nullish().transform((value) => value || null),
    /** Adresse oder Domain je Eintrag; leer: jeder Absender */
    allowedSenders: z
      .array(z.string().max(320))
      .max(200)
      .default([])
      .transform(normalizeSenders)
      .refine((list) => list.every((entry) => /^[^\s,;<>]+$/.test(entry)), "Je Eintrag eine Adresse oder Domain ohne Leerzeichen"),
    /** Was nach dem Ablegen mit der Mail im Postfach geschieht */
    afterFetch: z.enum(["seen", "move", "delete", "keep"]).default("seen"),
    /** Zielordner bei „move“ */
    archiveFolder: folderName.nullish().transform((value) => value || null),
    enabled: z.boolean().default(true),
  })
  .superRefine((s, ctx) => {
    if (s.transport === "instance") {
      if (s.username || s.host || s.port != null || s.secure != null || s.password) ctx.addIssue({ code: "custom", message: MANAGED });
      return;
    }
    if (s.transport === "graph") {
      if (!MAILBOX.test(s.username)) ctx.addIssue({ code: "custom", path: ["username"], message: "Adresse des Postfachs fehlt, z. B. rechnungen@firma.de" });
      return;
    }
    if (!s.host) ctx.addIssue({ code: "custom", path: ["host"], message: "Server fehlt" });
    else if (!HOST.test(s.host)) ctx.addIssue({ code: "custom", path: ["host"], message: "Nur der Servername, z. B. imap.gmail.com" });
    if (s.port == null) ctx.addIssue({ code: "custom", path: ["port"], message: "Port fehlt" });
    if (s.secure == null) ctx.addIssue({ code: "custom", path: ["secure"], message: "Verschlüsselung fehlt" });
    if (!s.username) ctx.addIssue({ code: "custom", path: ["username"], message: "Benutzername fehlt" });
  })
  .transform((s) => (s.transport === "instance" && env().HABEN_MAIL_IMAP_FOLDER ? { ...s, folder: env().HABEN_MAIL_IMAP_FOLDER! } : s))
  .refine((s) => s.afterFetch !== "move" || !!s.archiveFolder, {
    path: ["archiveFolder"],
    message: "Zielordner fehlt",
  })
  .refine(
    (s) => s.afterFetch !== "move" || !s.archiveFolder || ![s.folder, s.outboundFolder].some((f) => f?.toLowerCase() === s.archiveFolder?.toLowerCase()),
    {
      path: ["archiveFolder"],
      message: "Der Zielordner muss ein anderer sein als Eingangs- und Ausgangsordner",
    },
  )
  .refine((s) => !s.outboundFolder || s.outboundFolder.toLowerCase() !== s.folder.toLowerCase(), {
    path: ["outboundFolder"],
    message: "Ausgangsordner und Eingangsordner müssen verschieden sein",
  });

export type InboxSettingsInput = z.input<typeof inboxSettingsSchema>;
export type InboxSettings = typeof schema.inboxSettings.$inferSelect;

export const GRAPH_FEHLT = "Für Microsoft 365 nutzt Haben den Zugang aus dem E-Mail-Versand. Richte dort zuerst den Versand über Microsoft 365 ein.";

export async function loadInboxSettings(): Promise<InboxSettings | null> {
  const [row] = await db.select().from(schema.inboxSettings).where(eq(schema.inboxSettings.id, 1));
  if (!env().HABEN_MAIL_IMAP_HOST) return row?.transport === "instance" ? null : (row ?? null);
  // Erst beim Abruf die Verbindungsdaten ergänzen. Auch die Belegliste und die Verfahrensdokumentation
  // lesen diese Funktion und brauchen nur die Regeln und den letzten Stand.
  return {
    id: 1,
    transport: "instance",
    username: "das Belegpostfach",
    host: null,
    port: null,
    secure: null,
    ciphertext: null,
    folder: env().HABEN_MAIL_IMAP_FOLDER ? "INBOX" : (row?.folder ?? "INBOX"),
    outboundFolder: row?.outboundFolder ?? null,
    allowedSenders: row?.allowedSenders ?? [],
    afterFetch: row?.afterFetch ?? "seen",
    archiveFolder: row?.archiveFolder ?? null,
    enabled: row?.enabled ?? true,
    lastRunAt: row?.lastRunAt ?? null,
    lastRejected: row?.lastRejected ?? 0,
    lastError: row?.lastError ?? null,
    updatedAt: row?.updatedAt ?? new Date(0),
  };
}

/** Für die Oberfläche: alles außer dem Passwort, dazu ob der E-Mail-Versand über Microsoft 365 läuft */
export async function inboxSummary() {
  const settings = await loadInboxSettings();
  const last = await db.select().from(schema.inboxMessages).orderBy(desc(schema.inboxMessages.createdAt)).limit(5);
  const mail = await storedGraph();
  return {
    settings: settings
      ? {
          managed: settings.transport === "instance",
          fixedFolder: !!env().HABEN_MAIL_IMAP_FOLDER,
          transport: settings.transport === "instance" ? ("imap" as const) : settings.transport,
          host: settings.host,
          port: settings.port,
          secure: settings.secure,
          username: settings.username,
          folder: settings.folder,
          outboundFolder: settings.outboundFolder,
          allowedSenders: settings.allowedSenders,
          afterFetch: settings.afterFetch,
          archiveFolder: settings.archiveFolder,
          enabled: settings.enabled,
          lastRunAt: settings.lastRunAt,
          lastRejected: settings.lastRejected,
          lastError: settings.lastError,
        }
      : null,
    last,
    presets: IMAP_PRESETS,
    graphBereit: mail?.transport === "graph",
  };
}

/** Zugang je Weg: bei Microsoft 365 weder Server noch Passwort, bei IMAP das neue oder das gespeicherte Passwort */
async function zugang(data: z.output<typeof inboxSettingsSchema>, password: string | undefined, existing: InboxSettings | null) {
  if (data.transport === "graph") {
    if (!(await storedGraph())) throw new InboxError(GRAPH_FEHLT);
    return { host: null, port: null, secure: null, ciphertext: null };
  }
  const kept = existing?.transport === "imap" ? existing.ciphertext : null;
  if (!password && !kept) throw new InboxError("Passwort fehlt.");
  return {
    host: data.host!,
    port: data.port!,
    secure: data.secure!,
    ciphertext: password ? encrypt(new TextEncoder().encode(password)) : kept!,
  };
}

export async function saveInboxSettings(actor: string, input: InboxSettingsInput): Promise<void> {
  const { password, ...parsed } = inboxSettingsSchema.parse(input);
  if (env().HABEN_MAIL_IMAP_HOST) {
    if (parsed.transport !== "instance") throw new InboxError(MANAGED);
    const { folder, outboundFolder, allowedSenders, afterFetch, archiveFolder, enabled } = parsed;
    const preferences = {
      ...(env().HABEN_MAIL_IMAP_FOLDER ? {} : { folder }),
      outboundFolder,
      allowedSenders,
      afterFetch,
      archiveFolder: afterFetch === "move" ? archiveFolder : null,
      enabled,
      updatedAt: new Date(),
    };
    await withActor(actor, (tx) =>
      tx
        .insert(schema.inboxSettings)
        .values({ id: 1, transport: "instance", username: "", ...preferences })
        .onConflictDoUpdate({ target: schema.inboxSettings.id, set: preferences }),
    );
    return;
  }
  if (parsed.transport === "instance") throw new InboxError("Richte zuerst das Postfach ein.");
  const existing = await loadInboxSettings();
  const values = {
    ...parsed,
    ...(await zugang(parsed, password, existing)),
    archiveFolder: parsed.afterFetch === "move" ? parsed.archiveFolder : null,
    updatedAt: new Date(),
  };
  await withActor(actor, (tx) =>
    tx
      .insert(schema.inboxSettings)
      .values({ id: 1, ...values })
      .onConflictDoUpdate({ target: schema.inboxSettings.id, set: values }),
  );
}

export async function deleteInboxSettings(actor: string): Promise<void> {
  if (env().HABEN_MAIL_IMAP_HOST) throw new InboxError(MANAGED);
  await withActor(actor, (tx) => tx.delete(schema.inboxSettings).where(eq(schema.inboxSettings.id, 1)));
}
