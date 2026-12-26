import {
  MAIL_LANGUAGES,
  MAIL_TEMPLATE_KINDS,
  mailTemplateMapSchema,
  MAX_NAMED_MAIL_TEMPLATES,
  namedMailTemplateProblem,
  type MailLanguage,
  type MailNamedTemplate,
  type MailTemplateKind,
} from "@haben/core";
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { encrypt } from "../../crypto.ts";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { env } from "../../env.ts";
import { markenVorlagenSetzen, MAX_MARKENPROFILE } from "../stammdaten/index.ts";
import { localOwnerEmail } from "./recipient.ts";
import type { MailSettingsRow } from "./transport.ts";
import { MailError } from "./errors.ts";
import { readCertificate } from "./graph/certificate.ts";

/** Bekannte Anbieter zum Vorbelegen; Gmail und GMX brauchen ein App-Passwort bzw. freigeschaltetes SMTP */
export const SMTP_PRESETS = {
  gmail: { label: "Gmail", host: "smtp.gmail.com", port: 465, secure: true },
  gmx: { label: "GMX", host: "mail.gmx.net", port: 465, secure: true },
  webde: { label: "web.de", host: "smtp.web.de", port: 587, secure: false },
  posteo: { label: "Posteo", host: "posteo.de", port: 465, secure: true },
  mailbox: { label: "mailbox.org", host: "smtp.mailbox.org", port: 465, secure: true },
} as const;

const email = z.string().trim().email("Keine gültige E-Mail-Adresse");
const serverName = (beispiel: string) =>
  z
    .string()
    .trim()
    .max(253)
    .regex(/^[A-Za-z0-9.-]*$/, `Nur der Servername, z. B. ${beispiel}`);
const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const namedTemplateSchema = z
  .object({
    id: z.string().trim().min(1).max(40),
    name: z.string().trim().min(1, "Name der Vorlage fehlt").max(60, "Name der Vorlage: höchstens 60 Zeichen"),
    kind: z.enum(Object.keys(MAIL_TEMPLATE_KINDS) as [MailTemplateKind, ...MailTemplateKind[]]),
    language: z.enum(Object.keys(MAIL_LANGUAGES) as [MailLanguage, ...MailLanguage[]]),
    subject: z.string().trim().max(300).default(""),
    body: z.string().trim().max(5000).default(""),
  })
  .refine((t) => (MAIL_TEMPLATE_KINDS[t.kind].languages as readonly MailLanguage[]).includes(t.language), {
    message: "Vorlagen für Mahnungen nur auf Deutsch",
    path: ["language"],
  });

/** Benannte Vorlagen (#2501); Namen wie in der Karte geprüft (namedMailTemplateProblem in @haben/core) */
const namedTemplatesSchema = z
  .array(namedTemplateSchema)
  .max(MAX_NAMED_MAIL_TEMPLATES, `Höchstens ${MAX_NAMED_MAIL_TEMPLATES} benannte Vorlagen`)
  .superRefine((list, ctx) => {
    const problem = list.map((t) => namedMailTemplateProblem(t, list)).find(Boolean);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
    if (new Set(list.map((t) => t.id)).size !== list.length) ctx.addIssue({ code: "custom", message: "Doppelte Kennung einer Vorlage" });
  })
  .transform((list): MailNamedTemplate[] => list);

/** Die Karte „E-Mail-Vorlagen“ (#2501) speichert für sich, ohne den Zugang */
export const mailTemplatesSchema = z.object({
  templates: mailTemplateMapSchema,
  namedTemplates: namedTemplatesSchema,
  /** Geänderte Vorlagen von Markenprofilen (#245); sie gehen denen der Firma vor */
  marken: z
    .array(z.object({ id: z.uuid(), templates: mailTemplateMapSchema }))
    .max(MAX_MARKENPROFILE)
    .default([]),
});
export type MailTemplatesInput = z.input<typeof mailTemplatesSchema>;

/** Was beide Versandwege teilen: Absender, Erinnerungen, Vorlagen */
const common = {
  fromAddress: email,
  /** leer: der Firmenname */
  fromName: z.string().trim().max(200).default(""),
  /** Antwortadresse (Reply-To), genau eine; leer: keine, Antworten gehen an den Absender */
  replyTo: z
    .string()
    .trim()
    .max(320)
    .refine((value) => value === "" || email.safeParse(value).success, "Keine gültige E-Mail-Adresse")
    .default(""),
  reminderTo: email,
  remindersEnabled: z.boolean(),
  reminderDays: z.array(z.number().int().min(0).max(60)).max(5),
  /** Vorlagen je Art und Sprache; fehlt das Feld, bleiben die gespeicherten (die Vorlagen haben eine eigene Karte, #2501) */
  templates: z.optional(mailTemplateMapSchema),
  /** Benannte Vorlagen (#2501); fehlt das Feld, bleiben die gespeicherten, etwa bei einer Übernahme aus einer älteren Datei */
  namedTemplates: z.optional(namedTemplatesSchema),
  pruefwertMail: z.boolean().default(true),
};

/** Absender, Erinnerungen und Vorlagen ohne Versandweg, für die Übernahme aus einer anderen Instanz */
export const mailCommonSchema = z.object(common);

const smtpSchema = z.object({
  transport: z.literal("smtp"),
  host: serverName("smtp.gmail.com").min(1, "Server fehlt"),
  port: z.number().int().min(1).max(65535),
  secure: z.boolean(),
  username: z.string().trim().min(1, "Benutzername fehlt").max(320),
  /** leer: das gespeicherte Passwort behalten */
  password: z.string().max(500).optional(),
  /** Ordner im eigenen Postfach für gesendete Mails (#2326); leer: keine Ablage. Steuerzeichen und „"“ verträgt IMAP nicht im Namen */
  sentFolder: z
    .string()
    .trim()
    .max(200)
    .regex(/^[^\p{Cc}"\\]*$/u, "Der Ordnername darf keine Anführungszeichen, Backslashes oder Steuerzeichen enthalten")
    .default(""),
  /** leer: aus dem SMTP-Server abgeleitet (imapHostFor in ablage.ts) */
  imapHost: serverName("imap.gmail.com").default(""),
  ...common,
});

/** Nur die Angaben der Firma, keine vom Browser vorgegebenen Zugangsdaten. */
export const mailPreferencesSchema = smtpSchema
  .pick({
    replyTo: true,
    reminderTo: true,
    remindersEnabled: true,
    reminderDays: true,
    pruefwertMail: true,
    sentFolder: true,
  })
  .strict();
type MailPreferences = z.input<typeof mailPreferencesSchema>;

const graphSchema = z.object({
  transport: z.literal("graph"),
  /** Verzeichnis-ID (GUID) oder Domäne des Tenants, z. B. firma.onmicrosoft.com */
  graphTenantId: z
    .string()
    .trim()
    .refine((v) => guid.test(v) || /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(v), "Tenant-ID fehlt oder ist ungültig (GUID oder Domäne)"),
  graphClientId: z.string().trim().regex(guid, "Die Anwendungs-ID (Client-ID) ist eine GUID"),
  graphAuth: z.enum(["secret", "certificate"]),
  /** Postfach, aus dem gesendet wird (UPN oder Objekt-ID), wenn es von der Absenderadresse abweicht */
  graphMailbox: z.string().trim().max(320).default(""),
  /** Client Secret; leer: das gespeicherte behalten */
  clientSecret: z.string().max(500).optional(),
  /** Zertifikat und privater Schlüssel (PEM); beide leer: die gespeicherten behalten */
  certificatePem: z.string().max(20_000).optional(),
  privateKeyPem: z.string().max(20_000).optional(),
  ...common,
});

/** Eingaben ohne `transport` gelten als SMTP, wie vor dem zweiten Versandweg */
export const mailSettingsSchema = z.preprocess(
  (value) => (value && typeof value === "object" && !("transport" in value) ? { ...value, transport: "smtp" } : value),
  z.discriminatedUnion("transport", [smtpSchema, graphSchema]),
);

export type MailSettingsInput = (Omit<z.input<typeof smtpSchema>, "transport"> & { transport?: "smtp" }) | z.input<typeof graphSchema>;

const NO_SMTP = { host: null, port: null, secure: null, username: null, sentFolder: "", imapHost: "" } as const;
const NO_GRAPH = { graphTenantId: null, graphClientId: null, graphAuth: null, graphThumbprint: null, graphMailbox: null } as const;

async function storedMailSettings() {
  const [row] = await db.select().from(schema.mailSettings).where(eq(schema.mailSettings.id, 1));
  return row;
}

/** Ein bestehender Graph-Abruf bleibt von einer reinen SMTP-Vorgabe unabhängig. */
export async function storedGraph() {
  const row = await storedMailSettings();
  return row?.transport === "graph" ? { ...row, transport: row.transport } : null;
}

export async function loadMailSettings(): Promise<MailSettingsRow | null> {
  const row = await storedMailSettings();
  const from = env().HABEN_MAIL_FROM;
  if (!from) return row && row.transport !== "instance" ? { ...row, transport: row.transport } : null;
  // Nur beim Versand sieht der Transport den Server und das Passwort. Ein früher eingetragener IMAP-Server
  // darf insbesondere das SMTP-Passwort der Instanz nicht durch die Ablage erhalten.
  return {
    ...NO_SMTP,
    ...NO_GRAPH,
    id: 1,
    transport: "smtp",
    managed: true,
    ciphertext: null,
    fromAddress: from.address,
    fromName: from.name,
    replyTo: row?.replyTo ?? "",
    sentFolder: row?.sentFolder ?? "",
    reminderTo: row?.reminderTo || (await localOwnerEmail()) || "",
    remindersEnabled: row?.remindersEnabled ?? true,
    reminderDays: row?.reminderDays ?? [7, 1],
    pruefwertMail: row?.pruefwertMail ?? true,
    templates: row?.templates ?? {},
    namedTemplates: row?.namedTemplates ?? [],
    updatedAt: row?.updatedAt ?? new Date(0),
  };
}

/** Bei Vorgabe der Instanz bleiben auch Absender und Absendername auf dem Server. */
export async function mailSettingsSummary() {
  const row = await loadMailSettings();
  if (!row) return null;
  const { ciphertext, ...rest } = row;
  return {
    ...rest,
    ...(row.managed ? { fromAddress: "", fromName: "" } : {}),
    hasSecret: ciphertext !== null,
    reminderDays: [...rest.reminderDays].sort((a, b) => b - a),
  };
}

const MANAGED = "Der E-Mail-Zugang steht in der Konfiguration der Instanz.";

async function savePreferences(tx: Tx, values: z.output<typeof mailPreferencesSchema> | Omit<z.output<typeof mailTemplatesSchema>, "marken">) {
  const changes = { ...values, updatedAt: new Date() };
  await tx
    .insert(schema.mailSettings)
    .values({ id: 1, transport: "instance", fromAddress: "", reminderTo: "", ...changes })
    .onConflictDoUpdate({ target: schema.mailSettings.id, set: changes });
}

export async function saveMailPreferences(actor: string, input: MailPreferences) {
  if (!env().HABEN_MAIL_FROM) throw new MailError("Richte zuerst den E-Mail-Zugang ein.");
  const data = mailPreferencesSchema.parse(input);
  const reminderDays = [...new Set(data.reminderDays)].sort((a, b) => b - a);
  await withActor(actor, (tx) => savePreferences(tx, { ...data, reminderDays }));
}

/** Die Spalten des gewählten Versandwegs samt Geheimnis; ein leeres Geheimnis behält das gespeicherte, wenn es zum selben Weg gehört */
function credentials(data: z.output<typeof mailSettingsSchema>, existing: Awaited<ReturnType<typeof loadMailSettings>>) {
  if (data.transport === "smtp") {
    const keep = existing?.transport === "smtp" ? existing.ciphertext : null;
    if (!data.password && !keep) throw new MailError("Das Passwort fehlt.");
    return {
      ...NO_GRAPH,
      transport: "smtp" as const,
      host: data.host,
      port: data.port,
      secure: data.secure,
      username: data.username,
      sentFolder: data.sentFolder,
      imapHost: data.imapHost,
      ciphertext: data.password ? encrypt(new TextEncoder().encode(data.password)) : keep,
    };
  }
  const base = {
    ...NO_SMTP,
    transport: "graph" as const,
    graphTenantId: data.graphTenantId,
    graphClientId: data.graphClientId,
    graphAuth: data.graphAuth,
    graphMailbox: data.graphMailbox || null,
  };
  const kept = existing?.transport === "graph" && existing.graphAuth === data.graphAuth;
  if (data.graphAuth === "secret") {
    if (!data.clientSecret && !(kept && existing.ciphertext)) throw new MailError("Das Client Secret fehlt.");
    return {
      ...base,
      graphThumbprint: null,
      ciphertext: data.clientSecret ? encrypt(new TextEncoder().encode(data.clientSecret.trim())) : existing!.ciphertext,
    };
  }
  const { certificatePem, privateKeyPem } = data;
  if (!certificatePem?.trim() && !privateKeyPem?.trim()) {
    if (!(kept && existing.ciphertext && existing.graphThumbprint)) throw new MailError("Zertifikat und privater Schlüssel fehlen.");
    return { ...base, graphThumbprint: existing.graphThumbprint, ciphertext: existing.ciphertext };
  }
  if (!certificatePem?.trim() || !privateKeyPem?.trim()) throw new MailError("Zertifikat und privater Schlüssel gehören zusammen: Beide Dateien angeben.");
  const certificate = readCertificate(certificatePem, privateKeyPem);
  return { ...base, graphThumbprint: certificate.thumbprint, ciphertext: encrypt(new TextEncoder().encode(certificate.privateKeyPem)) };
}

/**
 * Ob die Eingabe den Zugang ändert: anderer Server, Benutzer, Tenant oder anderes Postfach, oder ein neu eingegebenes Geheimnis.
 * Bei Graph ohne eigenes Postfach bestimmt die Absenderadresse das Postfach.
 */
export async function mailTargetChanged(input: MailSettingsInput): Promise<boolean> {
  if (env().HABEN_MAIL_FROM) return false;
  const data = mailSettingsSchema.parse(input);
  const existing = await loadMailSettings();
  if (existing?.transport !== data.transport) return true;
  if (data.transport === "smtp")
    return (
      Boolean(data.password) ||
      (["host", "port", "secure", "username"] as const).some((key) => existing[key] !== data[key]) ||
      (existing.imapHost ?? "") !== data.imapHost
    );
  return (
    Boolean(data.clientSecret || data.certificatePem || data.privateKeyPem) ||
    (["graphTenantId", "graphClientId", "graphAuth"] as const).some((key) => existing[key] !== data[key]) ||
    (existing.graphMailbox || existing.fromAddress) !== (data.graphMailbox || data.fromAddress)
  );
}

export async function saveMailSettings(actor: string, input: MailSettingsInput): Promise<void> {
  if (env().HABEN_MAIL_FROM) throw new MailError(MANAGED);
  const data = mailSettingsSchema.parse(input);
  const existing = await loadMailSettings();
  const values = {
    fromAddress: data.fromAddress,
    fromName: data.fromName,
    replyTo: data.replyTo,
    reminderTo: data.reminderTo,
    remindersEnabled: data.remindersEnabled,
    reminderDays: [...new Set(data.reminderDays)].sort((a, b) => b - a),
    ...(data.templates ? { templates: data.templates } : {}),
    ...(data.namedTemplates ? { namedTemplates: data.namedTemplates } : {}),
    pruefwertMail: data.pruefwertMail,
    ...credentials(data, existing),
    updatedAt: new Date(),
  };
  await withActor(actor, (tx) =>
    tx
      .insert(schema.mailSettings)
      .values({ id: 1, ...values })
      .onConflictDoUpdate({ target: schema.mailSettings.id, set: values }),
  );
}

/**
 * Absender, Erinnerungen und Vorlagen aus der Einstellungsdatei einer anderen Instanz (#488), ohne Zugang. Eine Vorgabe der Instanz
 * bleibt beim Import unangetastet.
 */
export async function putMailTemplates(tx: Tx, input: z.input<typeof mailCommonSchema>): Promise<boolean> {
  const data = mailCommonSchema.parse(input);
  const m = schema.mailSettings;
  const [vorher] = await tx
    .select({ transport: m.transport, graphMailbox: m.graphMailbox, fromAddress: m.fromAddress })
    .from(m)
    .where(eq(m.id, 1))
    .for("update");
  if (!vorher || vorher.transport === "instance" || env().HABEN_MAIL_FROM) return false;
  // Graph ohne eigenes Postfach sendet aus dem Postfach der Absenderadresse (transport-graph.ts): Sie gehört dann zum Zugang
  const fromAddress = vorher.transport === "graph" && !vorher.graphMailbox ? vorher.fromAddress : data.fromAddress;
  await tx
    .update(m)
    .set({ ...data, fromAddress, reminderDays: [...new Set(data.reminderDays)].sort((a, b) => b - a), updatedAt: new Date() })
    .where(eq(m.id, 1));
  return true;
}

/** Vorlagen, benannte Vorlagen und die der Markenprofile (#245) in einem Zug; nur bei eingerichtetem Zugang, denn ohne ihn gibt es keinen Versand */
export async function saveMailTemplates(actor: string, input: MailTemplatesInput): Promise<void> {
  const { marken, ...vorlagen } = mailTemplatesSchema.parse(input);
  await withActor(actor, async (tx) => {
    if (env().HABEN_MAIL_FROM) await savePreferences(tx, vorlagen);
    else {
      const updated = await tx
        .update(schema.mailSettings)
        .set({ ...vorlagen, updatedAt: new Date() })
        .where(and(eq(schema.mailSettings.id, 1), ne(schema.mailSettings.transport, "instance")))
        .returning({ id: schema.mailSettings.id });
      if (updated.length === 0) throw new MailError("Richte zuerst den E-Mail-Zugang ein, dann lassen sich Vorlagen speichern.");
    }
    for (const { id, templates } of marken) await markenVorlagenSetzen(tx, id, templates);
  });
}

export async function deleteMailSettings(actor: string): Promise<void> {
  if (env().HABEN_MAIL_FROM) throw new MailError(MANAGED);
  await withActor(actor, (tx) => tx.delete(schema.mailSettings).where(eq(schema.mailSettings.id, 1)));
}
