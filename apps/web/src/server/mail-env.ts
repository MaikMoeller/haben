import { smtpAccessFromUrl } from "@speicherstadt/mail/smtp";
import { z } from "zod";

/** Nur SMTP mit verpflichtendem STARTTLS oder direktem TLS. Auch bei einer kaputten URL bleibt das Passwort aus der Meldung. */
export const systemSmtpUrl = z
  .string()
  .transform((value, ctx) => {
    try {
      const url = new URL(value);
      const access = smtpAccessFromUrl(value);
      if (
        access.host &&
        url.port !== "0" &&
        access.security !== "none" &&
        !url.search &&
        !url.hash &&
        (!url.pathname || url.pathname === "/") &&
        !/\s/.test(value) &&
        Boolean(url.username) === Boolean(url.password)
      )
        return access;
    } catch {
      // Nicht den Fehler des URL-Parsers weitergeben: Er enthält die Eingabe.
    }
    ctx.addIssue({ code: "custom", message: "SMTP-Adresse mit smtp:// oder smtps:// und ohne Pfad oder Parameter angeben." });
    return z.NEVER;
  })
  .optional()
  .meta({ ebene: "betreiber", geheim: true, description: "SMTP-Zugang für Mails an den Inhaber. Nur zusammen mit HABEN_SYSTEM_MAIL_FROM." });

const host = z
  .string()
  .trim()
  .max(253)
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/, "Nur den Servernamen angeben")
  .optional();
const port = z
  .string()
  .regex(/^[0-9]{1,5}$/)
  .transform(Number)
  .pipe(z.number().int().min(1).max(65535))
  .optional();
const user = z
  .string()
  .trim()
  .min(1)
  .max(320)
  .regex(/^[^\p{Cc}]+$/u)
  .optional();
const password = z
  .string()
  .min(1)
  .max(500)
  .regex(/^[^\p{Cc}]+$/u, "Ungültiges Passwort")
  .regex(/\S/, "Leeres Passwort")
  .optional();
const secure = z
  .enum(["true", "false"])
  .transform((value) => value === "true")
  .optional();
const from = z
  .string()
  .trim()
  .max(524)
  .transform((value, ctx) => {
    const match = /^([^<>\p{Cc}]+)<([^<>]+)>$/u.exec(value);
    const name = match?.[1]?.trim() ?? "";
    const address = match?.[2] ?? value;
    if (name.length <= 200 && z.email().safeParse(address).success) return { name, address };
    ctx.addIssue({ code: "custom", message: "Eine Absenderadresse angeben, etwa Rechnung <rechnung@firma.example>." });
    return z.NEVER;
  })
  .optional();

export const instanceMailEnv = {
  HABEN_MAIL_SMTP_HOST: host.meta({ ebene: "instanz", description: "SMTP-Server für alle ausgehenden E-Mails." }),
  HABEN_MAIL_SMTP_PORT: port.meta({ ebene: "instanz", description: "Port für SMTP, meist 465 oder 587." }),
  HABEN_MAIL_SMTP_SECURE: secure.meta({ ebene: "instanz", description: "true für direktes TLS, false für verpflichtendes STARTTLS." }),
  HABEN_MAIL_SMTP_USER: user.meta({ ebene: "instanz", description: "Benutzername für SMTP." }),
  HABEN_MAIL_SMTP_PASSWORD: password.meta({ ebene: "instanz", geheim: true, description: "Passwort für SMTP." }),
  HABEN_MAIL_FROM: from.meta({ ebene: "instanz", description: "Absenderadresse für SMTP, optional mit Name." }),
  HABEN_MAIL_IMAP_HOST: host.meta({ ebene: "instanz", description: "IMAP-Server für das Belegpostfach." }),
  HABEN_MAIL_IMAP_PORT: port.meta({ ebene: "instanz", description: "Port für IMAP, meist 993 oder 143." }),
  HABEN_MAIL_IMAP_SECURE: secure.meta({
    ebene: "instanz",
    description: "true für direktes TLS, false für verpflichtendes STARTTLS. Ohne Angabe direktes TLS außer auf Port 143.",
  }),
  HABEN_MAIL_IMAP_USER: user.meta({ ebene: "instanz", description: "Benutzername für IMAP." }),
  HABEN_MAIL_IMAP_PASSWORD: password.meta({ ebene: "instanz", geheim: true, description: "Passwort für IMAP." }),
  HABEN_MAIL_IMAP_FOLDER: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^\p{Cc}]+$/u)
    .optional()
    .meta({ ebene: "instanz", description: "Fester Ordner für Eingangsrechnungen, sonst Auswahl in Haben." }),
};

export const mailGroups = [
  {
    required: ["HABEN_MAIL_SMTP_HOST", "HABEN_MAIL_SMTP_PORT", "HABEN_MAIL_SMTP_SECURE", "HABEN_MAIL_SMTP_USER", "HABEN_MAIL_SMTP_PASSWORD", "HABEN_MAIL_FROM"],
    optional: [],
  },
  {
    required: ["HABEN_MAIL_IMAP_HOST", "HABEN_MAIL_IMAP_PORT", "HABEN_MAIL_IMAP_USER", "HABEN_MAIL_IMAP_PASSWORD"],
    optional: ["HABEN_MAIL_IMAP_FOLDER", "HABEN_MAIL_IMAP_SECURE"],
  },
] as const;

/** SMTP und IMAP lassen sich unabhängig voneinander vorgeben, jeden Zugang aber nur vollständig. */
export function checkMailEnv(value: z.infer<z.ZodObject<typeof instanceMailEnv>>, ctx: z.RefinementCtx) {
  for (const { required, optional } of mailGroups) {
    if (![...required, ...optional].some((key) => value[key] !== undefined)) continue;
    for (const key of required) if (value[key] === undefined) ctx.addIssue({ code: "custom", path: [key], message: "fehlt für den E-Mail-Zugang der Instanz" });
  }
}
