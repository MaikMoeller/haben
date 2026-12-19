import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/* Abweichende Postanschrift in den Firmendaten (#923): ganz oder gar nicht, leer = Anschrift oben. Daten erfunden. */
describe.skipIf(!testDatabaseUrl)("Abweichende Postanschrift speichern (Postgres, #923)", () => {
  let sql: postgres.Sql;
  let company: typeof import("./company.ts");
  let guard: typeof import("../auswertungen/settings-guard.ts");
  const today = "2026-11-29";
  const ganz = { postanschriftAdresszusatz: "c/o Musterbüro#12", postanschriftStrasse: "Hafenweg 3", postanschriftPlz: "20457", postanschriftOrt: "Hamburg" };
  const leer = { postanschriftAdresszusatz: "", postanschriftStrasse: "", postanschriftPlz: "", postanschriftOrt: "" };

  beforeAll(async () => {
    sql = await setupTestDb();
    company = await import("./company.ts");
    guard = await import("../auswertungen/settings-guard.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  const gespeichert = () => sql`select postanschrift_adresszusatz, postanschrift_strasse, postanschrift_plz, postanschrift_ort, strasse from company`;
  const mit = async (werte: Record<string, unknown>) => company.companySchema.safeParse({ ...(await company.loadCompany()), ...werte });

  it("speichert sie mit den Firmendaten neben der Firmenanschrift und leert sie wieder", async () => {
    await sql`insert into company(id, strasse, plz, ort) values (1, 'Lindenstraße 12', '10969', 'Berlin') on conflict (id) do update set strasse = excluded.strasse`;
    await guard.saveCompany("test-user", (await mit(ganz)).data!, today);
    expect(await gespeichert()).toEqual([
      {
        postanschrift_adresszusatz: "c/o Musterbüro#12",
        postanschrift_strasse: "Hafenweg 3",
        postanschrift_plz: "20457",
        postanschrift_ort: "Hamburg",
        strasse: "Lindenstraße 12",
      },
    ]);
    await guard.saveCompany("test-user", (await mit(leer)).data!, today);
    expect(await gespeichert()).toEqual([
      { postanschrift_adresszusatz: "", postanschrift_strasse: "", postanschrift_plz: "", postanschrift_ort: "", strasse: "Lindenstraße 12" },
    ]);
  });

  it("nimmt Straße, PLZ und Ort nur zusammen an, den Zusatz auch allein", async () => {
    const pruefe = async (werte: Record<string, string>) => (await mit({ ...leer, ...werte })).error?.issues.map((issue) => issue.message);
    expect(await pruefe(ganz)).toBeUndefined();
    expect(await pruefe({ postanschriftAdresszusatz: "c/o Musterbüro#12" })).toBeUndefined();
    expect(await pruefe({ postanschriftStrasse: "Postfach 12 34", postanschriftOrt: "Hamburg" })).toEqual([
      "Abweichende Postanschrift: Straße, PLZ und Ort angeben oder alle drei leer lassen",
    ]);
    expect(await pruefe({ ...ganz, postanschriftPlz: "2045" })).toEqual(["PLZ hat fünf Ziffern"]);
  });

  it("trimmt die deutsche Firmen-PLZ und prüft die eigene USt-IdNr. am Server nur auf ihr Format", async () => {
    expect((await mit({ plz: " 10115 ", ustId: " DE136695977 " })).data).toMatchObject({ plz: "10115", ustId: "DE136695977" });
    expect((await mit({ plz: "", ustId: "" })).success).toBe(true);
    expect((await mit({ plz: "1010", ustId: "DE13669597" })).error?.issues.map(({ path }) => path)).toEqual([["plz"], ["ustId"]]);
    expect((await mit({ ustId: " " })).success).toBe(false);
  });

  it("lehnt eine halbe Anschrift auch an der Datenbank ab, an Zod vorbei", async () => {
    await sql`insert into company(id) values (1) on conflict (id) do nothing`;
    await expect(sql`update company set postanschrift_strasse = 'Hafenweg 3', postanschrift_plz = '', postanschrift_ort = 'Hamburg'`).rejects.toThrow(
      /company_postanschrift_ganz/,
    );
    await expect(sql`update company set postanschrift_strasse = '', postanschrift_plz = '20457', postanschrift_ort = ''`).rejects.toThrow(
      /company_postanschrift_ganz/,
    );
    await sql`update company set postanschrift_adresszusatz = 'c/o Musterbüro#12', postanschrift_strasse = '', postanschrift_plz = '', postanschrift_ort = ''`;
  });

  it("lässt sie unverändert, wenn die Angaben fehlen, etwa in einer Einstellungsdatei vor #923", async () => {
    await guard.saveCompany("test-user", (await mit(ganz)).data!, today);
    const { postanschriftAdresszusatz: _z, postanschriftStrasse: _s, postanschriftPlz: _p, postanschriftOrt: _o, ...ohne } = await company.loadCompany();
    await guard.saveCompany("test-user", company.companySchema.parse(ohne), today);
    expect((await gespeichert())[0]).toMatchObject({ postanschrift_strasse: "Hafenweg 3", postanschrift_plz: "20457" });
  });
});
