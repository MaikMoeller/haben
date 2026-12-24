import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { instanceMailEnv } from "../../apps/web/src/server/mail-env.ts";
import { manifest } from "./manifest.ts";

const deployment = (path: string) => readFileSync(new URL(`../../deploy/${path}`, import.meta.url), "utf8");

test("alle Mailvorgaben erreichen über die Compose-Vorlage nur die App und Passwortdateien bleiben schreibgeschützt", () => {
  const { services } = Bun.YAML.parse(deployment("compose.yml")) as {
    services: Record<string, { environment?: Record<string, string>; volumes?: unknown[] }>;
  };
  const names = Object.keys(instanceMailEnv);
  const example = deployment("compose.env.example");
  const podman = deployment("haben.env.example");
  for (const protocol of ["smtp", "imap"]) {
    const file = `HABEN_MAIL_${protocol.toUpperCase()}_PASSWORD_FILE`;
    const target = `/run/secrets/haben-${protocol}`;
    expect(services.app?.environment?.[file]).toBe(`\${${file}:+${target}}`);
    expect(services.app?.volumes).toContainEqual(
      expect.objectContaining({ type: "bind", source: `\${${file}:-/dev/null}`, target, read_only: true, bind: { create_host_path: false } }),
    );
    expect(example).toContain(`\n${file}=\n`);
    expect(deployment("quadlet/haben-app.container")).toContain(`${file}=${target}`);
    expect(podman).toContain(`\n# ${file}=${target}\n`);
  }
  for (const name of names) {
    expect(services.app?.environment?.[name]).toBe(`\${${name}:-}`);
    expect(example).toContain(`\n${name}=\n`);
    // Passwörter kommen unter Podman nur aus den Secrets
    if (!name.endsWith("_PASSWORD")) expect(podman).toContain(`\n# ${name}=`);
  }
  for (const [service, config] of Object.entries(services)) {
    if (service !== "app") expect(Object.keys(config.environment ?? {}).filter((key) => key.startsWith("HABEN_MAIL_"))).toEqual([]);
  }
});

test("das Manifest verlangt jeden Zugang für sich mit allen Pflichtangaben", () => {
  const rules = manifest().env.allOf;
  for (const [key, required] of [
    ["HABEN_MAIL_FROM", ["HABEN_MAIL_FROM", "HABEN_MAIL_SMTP_USER", "HABEN_MAIL_SMTP_PASSWORD"]],
    ["HABEN_MAIL_IMAP_FOLDER", ["HABEN_MAIL_IMAP_HOST", "HABEN_MAIL_IMAP_USER", "HABEN_MAIL_IMAP_PASSWORD"]],
  ] as const) {
    const rule = rules.find((r) => "anyOf" in r.if && r.if.anyOf?.some((part) => part.required?.[0] === key));
    expect(rule?.then.required).toEqual(expect.arrayContaining([...required]));
  }
});

test.each(["HABEN_MAIL_SMTP_HOST", "HABEN_MAIL_IMAP_HOST"] as const)("%s erlaubt im Manifest wie beim Start Großbuchstaben (#2758)", (key) => {
  const host = "Mail.Firma.example";
  expect(instanceMailEnv[key].parse(host)).toBe(host);
  const feld = manifest().env.properties[key];
  if (!feld || typeof feld !== "object" || !feld.pattern) throw new Error("Servermuster fehlt.");
  expect(host).toMatch(new RegExp(feld.pattern, "u"));
});
