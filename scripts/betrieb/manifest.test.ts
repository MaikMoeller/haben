import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { envSchema } from "../../apps/web/src/server/env.ts";
import { SECRET_DATEI_VARIABLEN } from "../../apps/web/src/server/secret-dateien.ts";
import { workerEnvironment } from "../../packages/elster/src/process-client.ts";
import { manifest } from "./manifest.ts";

test("das Release enthält das aktuelle Betriebs-Manifest (bun scripts/betrieb/manifest.ts)", () => {
  const datei = readFileSync(new URL("../../deploy/manifest.json", import.meta.url), "utf8");
  expect(JSON.parse(datei)).toEqual(manifest());
});

test("jeder öffentliche Eintrag hat eine Ebene und einen Hinweis, interne Variablen fehlen", () => {
  const { env } = manifest();
  expect(env.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
  expect(env.type).toBe("object");
  for (const [name, feld] of Object.entries(envSchema.shape)) {
    if (feld.meta()?.intern) {
      expect(env.properties).not.toHaveProperty(name);
    } else {
      expect(env.properties[name], name).toMatchObject({
        ebene: expect.stringMatching(/^(betreiber|instanz|auto)$/),
        description: expect.stringMatching(/\S/),
      });
    }
  }
  expect(Object.keys(env.properties).filter((name) => /_TOKEN_URL$/.test(name))).toEqual([]);
  for (const name of ["ERIC_DOWNLOAD_URL", "ELSTER_SIMULIERT_DAUER_MS", "HABEN_COMMIT", "PDF_WORKER_PATH", "ERIC_WORKER_PATH"]) {
    expect(env.properties).not.toHaveProperty(name);
  }
});

test("die dokumentierten API-Adressen für Betreiber bleiben von Testadressen getrennt", () => {
  const { properties } = manifest().env;
  for (const name of ["LEXOFFICE_API_URL", "SEVDESK_API_URL"]) {
    expect(properties[name], name).toMatchObject({ ebene: "betreiber", anyOf: [{ const: "" }, { type: "string", format: "uri" }] });
  }
  for (const name of ["FASTBILL_API_URL", "MOCO_API_URL", "VIVID_API_URL", "ENABLE_BANKING_API_URL", "STRIPE_API_URL", "PAYPAL_API_URL", "EBAY_API_URL"]) {
    expect(properties).not.toHaveProperty(name);
  }
});

test("eine neue Variable ohne Ebene stoppt die Erzeugung und nennt den Namen", () => {
  const erweitert = envSchema.safeExtend({ NEU: envSchema.shape.OIDC_CLIENT_ID.unwrap() });
  expect(() => manifest(erweitert.toJSONSchema({ io: "input" }))).toThrow(/NEU.*ebene/);
});

test("auch eine interne Pflichtvariable fehlt in der Liste der Pflichtfelder", () => {
  const erweitert = envSchema.safeExtend({ NUR_TEST: envSchema.shape.OIDC_CLIENT_ID.unwrap().meta({ intern: true }) });
  const { env } = manifest(erweitert.toJSONSchema({ io: "input" }));
  expect(env.required).not.toContain("NUR_TEST");
  expect(env.properties).not.toHaveProperty("NUR_TEST");
});

test("Zugangsdaten werden als geheim gekennzeichnet und haben keinen Vorgabewert", () => {
  const { properties } = manifest().env;
  for (const name of [...SECRET_DATEI_VARIABLEN, "ENABLE_BANKING_KEY"]) {
    expect(properties[name], name).toMatchObject({ geheim: true });
    expect(properties[name]).not.toHaveProperty("default");
  }
  expect(properties.HABEN_ENCRYPTION_KEY).toMatchObject({ ebene: "auto" });
  expect(properties.BETTER_AUTH_URL).not.toHaveProperty("geheim");
});

test("der ERiC-Prozess erbt keine als geheim gekennzeichnete Variable, auch nicht den Pfad ihrer Datei", () => {
  const geheim = Object.entries(manifest().env.properties).flatMap(([name, feld]) =>
    typeof feld === "object" && feld.geheim === true ? [name, `${name}_FILE`] : [],
  );
  expect(geheim).toContain("DATABASE_URL");
  expect(Object.keys(workerEnvironment(Object.fromEntries(geheim.map((name) => [name, "x"]))))).toEqual([]);
});

test("das Eingabeschema behält Pflichtfelder, Muster, Grenzen und Standards vor der Umwandlung", () => {
  const { required, properties } = manifest().env;
  expect(required?.toSorted()).toEqual(["BETTER_AUTH_SECRET", "BETTER_AUTH_URL", "DATABASE_URL", "HABEN_ENCRYPTION_KEY"]);
  expect(properties.ELSTER_HERSTELLER_ID).toMatchObject({ type: "string", pattern: "^\\d{5}$", ebene: "betreiber" });
  expect(properties.LAYOUTS_MAX_COUNT).toMatchObject({ type: "integer", minimum: 1, ebene: "instanz" });
  expect(properties.EXTRACTION_MAX_PAGES).toMatchObject({ type: "integer", minimum: 1, maximum: 20, default: 4 });
  expect(properties.OIDC_ONLY).toMatchObject({ type: "string", enum: ["true", "false"], default: "false" });
  expect(properties.HABEN_TRUSTED_PROXIES).toMatchObject({ type: "string" });
});

test("SSO, Firmenportal und KI-Auslesung haben bedingte Pflichtfelder", () => {
  const { properties, allOf } = manifest().env;
  expect(properties.OIDC_CLIENT_SECRET).toMatchObject({ benoetigt: { OIDC_ONLY: "true" } });
  expect(properties.HABEN_FIRMENPORTAL_URL).toMatchObject({ benoetigt: { OIDC_ONLY: "true" } });
  const [sso, portal, ki] = allOf;
  expect(sso?.if).toEqual({ required: ["OIDC_ONLY"], properties: { OIDC_ONLY: { const: "true" } } });
  expect(sso?.then.required).toEqual(["OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "OIDC_GROUP_INHABER", "OIDC_GROUP_STEUERBERATUNG"]);
  // Compose gibt beide Schlüssel auch leer weiter. Nur nichtleere Werte zählen (deploy/compose.yml).
  expect(portal?.if).toEqual({ required: ["HABEN_FIRMENPORTAL_URL"], properties: { HABEN_FIRMENPORTAL_URL: { pattern: "\\S" } } });
  expect(portal?.then).toEqual({
    required: ["OIDC_ONLY"],
    properties: { OIDC_ONLY: { const: "true" } },
    not: { required: ["HABEN_FIRMEN"], properties: { HABEN_FIRMEN: { pattern: "\\S" } } },
  });
  expect(ki?.if).toEqual({
    anyOf: [
      { required: ["EXTRACTION_PROVIDER"], properties: { EXTRACTION_PROVIDER: { const: "openai-compatible" } } },
      { required: ["EXTRACTION_BASE_URL"], not: { required: ["EXTRACTION_PROVIDER"] } },
    ],
  });
  expect(ki?.then.required).toEqual(["EXTRACTION_BASE_URL", "EXTRACTION_MODEL"]);
});

test("der Release-Workflow lädt das Betriebs-Manifest zum Tag hoch", () => {
  const datei = readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8");
  const workflow = Bun.YAML.parse(datei) as { jobs: { sollbestand: { steps: { run?: string }[] } } };
  const upload = workflow.jobs.sollbestand.steps
    .flatMap(({ run }) => run?.split("\n") ?? [])
    .find((zeile) => zeile.trimStart().startsWith("gh release upload "));
  expect(upload).toMatch(/\s"?deploy\/manifest\.json"?(?:\s|$)/);
});
