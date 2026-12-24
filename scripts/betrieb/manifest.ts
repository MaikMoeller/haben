// bun scripts/betrieb/manifest.ts – nur das Eingabeschema, nie env() oder die Werte der laufenden Instanz.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { mailGroups } from "../../apps/web/src/server/mail-env.ts";
import { envSchema, SSO_PFLICHT } from "../../apps/web/src/server/env.ts";

export function manifest(schema = envSchema.toJSONSchema({ io: "input", target: "draft-2020-12" })) {
  const properties = Object.fromEntries(
    Object.entries(schema.properties ?? {}).filter(([name, feld]) => {
      if (typeof feld === "object" && feld.intern === true) return false;
      if (typeof feld !== "object" || typeof feld.ebene !== "string" || !["betreiber", "instanz", "auto"].includes(feld.ebene)) {
        throw new Error(`${name}: ebene fehlt oder ist ungültig`);
      }
      return true;
    }),
  );
  const required = schema.required?.filter((name) => Object.hasOwn(properties, name));
  // superRefine ist für Zod nicht in JSON Schema übersetzbar. Die App prüft beim Start auch die Werte selbst.
  const sso = { required: ["OIDC_ONLY"], properties: { OIDC_ONLY: { const: "true" } } };
  const allOf = [
    {
      if: sso,
      // biome-ignore lint/suspicious/noThenProperty: Schlüsselwort für Bedingungen in JSON Schema 2020-12
      then: { required: SSO_PFLICHT },
    },
    {
      if: { required: ["HABEN_FIRMENPORTAL_URL"], properties: { HABEN_FIRMENPORTAL_URL: { pattern: "\\S" } } },
      // biome-ignore lint/suspicious/noThenProperty: Schlüsselwort für Bedingungen in JSON Schema 2020-12
      then: { ...sso, not: { required: ["HABEN_FIRMEN"], properties: { HABEN_FIRMEN: { pattern: "\\S" } } } },
    },
    {
      if: {
        anyOf: [
          { required: ["EXTRACTION_PROVIDER"], properties: { EXTRACTION_PROVIDER: { const: "openai-compatible" } } },
          { required: ["EXTRACTION_BASE_URL"], not: { required: ["EXTRACTION_PROVIDER"] } },
        ],
      },
      // biome-ignore lint/suspicious/noThenProperty: Schlüsselwort für Bedingungen in JSON Schema 2020-12
      then: { required: ["EXTRACTION_BASE_URL", "EXTRACTION_MODEL"] },
    },
    ...mailGroups.map(({ required, optional }) => ({
      if: { anyOf: [...required, ...optional].map((name) => ({ required: [name], properties: { [name]: { pattern: "." } } })) },
      // biome-ignore lint/suspicious/noThenProperty: Schlüsselwort für Bedingungen in JSON Schema 2020-12
      then: { required },
    })),
  ];
  return { env: { ...schema, properties, required, allOf } };
}

if (import.meta.main) {
  const datei = "deploy/manifest.json";
  writeFileSync(datei, JSON.stringify(manifest()));
  execFileSync("bun", ["--bun", "biome", "format", "--write", datei], { stdio: "inherit" });
}
