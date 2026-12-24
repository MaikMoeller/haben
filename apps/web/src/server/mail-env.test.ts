import { expect, it } from "vitest";
import { envSchema } from "./env.ts";
import { mailGroups } from "./mail-env.ts";

const smtp = {
  HABEN_MAIL_SMTP_HOST: "smtp.example",
  HABEN_MAIL_SMTP_PORT: "587",
  HABEN_MAIL_SMTP_SECURE: "false",
  HABEN_MAIL_SMTP_USER: "name",
  HABEN_MAIL_SMTP_PASSWORD: "passwort",
  HABEN_MAIL_FROM: "Rechnung <rechnung@firma.example>",
};
const imap = {
  HABEN_MAIL_IMAP_HOST: "imap.example",
  HABEN_MAIL_IMAP_PORT: "993",
  HABEN_MAIL_IMAP_USER: "user",
  HABEN_MAIL_IMAP_PASSWORD: "anderes-passwort",
};

it("prüft die Zugänge einzeln und zusammen und meldet jede fehlende Pflichtangabe", () => {
  const all = { ...process.env, ...smtp, ...imap };
  expect(envSchema.parse({ ...process.env, ...smtp })).toMatchObject({
    HABEN_MAIL_SMTP_SECURE: false,
    HABEN_MAIL_SMTP_PORT: 587,
    HABEN_MAIL_FROM: { name: "Rechnung", address: "rechnung@firma.example" },
  });
  expect(envSchema.parse({ ...process.env, ...imap })).toMatchObject({ HABEN_MAIL_IMAP_PORT: 993 });
  expect(envSchema.safeParse(all).success).toBe(true);
  for (const { required } of mailGroups) for (const key of required) expect(envSchema.safeParse({ ...all, [key]: undefined }).error?.message).toContain(key);
  expect(envSchema.safeParse({ ...process.env, HABEN_MAIL_IMAP_FOLDER: "Post" }).success).toBe(false);
});
it("weist ungültige Werte ohne Ausgabe des Passworts ab", () => {
  for (const bad of [
    { HABEN_MAIL_SMTP_HOST: "https://smtp.example" },
    { HABEN_MAIL_SMTP_HOST: "---" },
    { HABEN_MAIL_SMTP_PORT: "0" },
    { HABEN_MAIL_SMTP_PORT: "65536" },
    { HABEN_MAIL_IMAP_PORT: "9.93" },
    { HABEN_MAIL_SMTP_SECURE: "ja" },
    { HABEN_MAIL_IMAP_SECURE: "1" },
    { HABEN_MAIL_IMAP_USER: "   " },
    { HABEN_MAIL_IMAP_PASSWORD: "   " },
    { HABEN_MAIL_FROM: "Name\r\nBcc: <mail@example.de>" },
    { HABEN_MAIL_FROM: "a@example.com,b@example.de" },
    { HABEN_MAIL_SMTP_PASSWORD: "geheim\n" },
  ]) {
    const result = envSchema.safeParse({ ...process.env, ...smtp, ...imap, ...bad });
    expect(result.success).toBe(false);
    expect(result.error?.message).not.toContain("geheim");
  }
});
