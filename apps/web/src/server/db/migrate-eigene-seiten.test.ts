import { expect, it } from "vitest";
import { testDatabaseUrl } from "../test-db.ts";
import { frischeDatenbank } from "./frische-datenbank.ts";
import { migrieren } from "./test-migrationen.ts";

it.skipIf(!testDatabaseUrl)(
  "behält bei eigenen Seiten Position, Öffnen und Änderungsprotokoll beim Update (#3242)",
  async () => {
    await frischeDatenbank(async (sql) => {
      await migrieren(sql, "0511_eigene_seiten");
      const vorher = await sql`insert into custom_pages (name, url, open_in_new_tab)
      values ('Lager', 'https://lager.example/', false), ('Portal', 'https://portal.example/', true)
      returning id, name, url, created_at, updated_at`;
      const protokoll = () => sql`select seq, row_hash from audit_log where table_name = 'custom_pages' order by seq`;
      const eintraege = await protokoll();
      expect(eintraege).toHaveLength(2);
      await migrieren(sql);
      expect(await sql`select * from custom_pages order by name`).toEqual([
        { ...vorher[0], position: "after", open_mode: "frame" },
        { ...vorher[1], position: "after", open_mode: "new_tab" },
      ]);
      expect(await protokoll()).toEqual(eintraege);
    });
  },
  180_000,
);
