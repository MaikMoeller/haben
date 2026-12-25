import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatPruefwert, parsePruefwert } from "../../apps/web/src/server/modules/auswertungen/integrity.ts";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { vergleichWeichtAb } from "../../apps/web/src/lib/backup-vergleich.ts";
import { setupTestDb, testDatabaseUrl } from "../../apps/web/src/server/test-db.ts";
import { ablegen, dumpAblegen, GEPRUEFT, neuerStand, programm, pruefen, type Stand, weitererSnapshot, zusammenfassung } from "./test-pruefen.ts";

/*
 * Der Prüfwert im Backup (#858): ablegen legt Nummer und Hash des Kopfs der Kette als pruefwert.txt neben den Dump, der
 * Test-Restore vergleicht diese Datei jedes älteren Stands mit der laufenden Datenbank. Wer Einträge ändert und die Kette
 * neu berechnet, hat danach eine in sich stimmige Kette, die zu keinem älteren Stand mehr passt.
 */

const arbeit = mkdtempSync(join(tmpdir(), "haben-pruefwert-"));
afterAll(() => rmSync(arbeit, { recursive: true, force: true }));

type Kopf = { seq: number; hash: string };

// Jeder Test startet ein Skript mit mehreren Aufrufen von psql, der Test-Restore legt dazu eine Datenbank an
describe.skipIf(!testDatabaseUrl)("Prüfwert im Backup (Postgres)", { timeout: 30_000 }, () => {
  let sql: postgres.Sql;
  /** Vier Einträge im Änderungsprotokoll der laufenden Datenbank, der letzte ist der Kopf */
  let kette: [Kopf, Kopf, Kopf, Kopf];

  const kontakt = (name: string) => sql`insert into contacts (name) values (${name})`;

  beforeAll(async () => {
    sql = await setupTestDb();
    for (const name of ["Muster Eins", "Muster Zwei", "Muster Drei", "Muster Vier"]) await kontakt(name);
    const zeilen = await sql<{ seq: string; hash: string }[]>`
      select seq, encode(row_hash, 'hex') as hash from audit_log order by seq desc limit 4`;
    const [vier, drei, zwei, eins] = zeilen.map((z) => ({ seq: Number(z.seq), hash: z.hash }));
    kette = [eins!, zwei!, drei!, vier!];
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  /** Ein Stand, dessen Dump die Kette bis zum heutigen Kopf enthält, samt Prüfwert und Prüffunktion */
  function standMitKette({ pruefwert = true, funktion = "haben_integrity_problems" } = {}): Stand {
    const s = neuerStand(arbeit);
    if (pruefwert) writeFileSync(join(s.stand, "pruefwert.txt"), datei(kette[3]));
    dumpAblegen(
      s,
      `CREATE TABLE audit_chain (seq bigint, hash bytea);
INSERT INTO audit_chain VALUES (${kette[3].seq}, '\\x${kette[3].hash}');
CREATE FUNCTION ${funktion}(integer) RETURNS TABLE (tabelle text, befund text)
  LANGUAGE sql AS 'SELECT NULL::text, NULL::text WHERE false';`,
    );
    return s;
  }

  const anderer = (kopf: Kopf): Kopf => ({ seq: kopf.seq, hash: kopf.hash.replace(/^./, (z) => (z === "0" ? "1" : "0")) });
  const datei = (kopf: Kopf) => `${formatPruefwert(kopf)}\n`;

  describe("ablegen", () => {
    /** pg_dump ohne Daten: Der Dump selbst ist hier nicht die Frage, und die Version auf dem Testrechner muss nicht zum Server passen */
    const dumpErsatz = (davor = "") => `#!/bin/sh\n${davor}\necho '-- PostgreSQL database dump complete'\n`;

    it("legt den Kopf der Kette in der Form ab, die „Änderungsprotokoll prüfen“ liest", async () => {
      const s = neuerStand(arbeit);
      programm(s.bin, "pg_dump", dumpErsatz());
      const lauf = ablegen(s);
      expect(lauf.stderr).toBe("");
      expect(lauf.status).toBe(0);
      const [kopf] = await sql<{ seq: string; hash: string }[]>`select seq, encode(hash, 'hex') as hash from audit_chain`;
      const inhalt = readFileSync(join(s.stand, "pruefwert.txt"), "utf8");
      expect(inhalt).toBe(datei({ seq: Number(kopf!.seq), hash: kopf!.hash }));
      expect(parsePruefwert(inhalt)).toEqual({ seq: Number(kopf!.seq), hash: kopf!.hash });
    });

    it("sichert auch ohne lesbaren Kopf der Kette, meldet es aber", async () => {
      const s = neuerStand(arbeit);
      programm(s.bin, "pg_dump", dumpErsatz());
      await sql`alter table audit_chain rename column hash to hash_alt`;
      const lauf = ablegen(s);
      await sql`alter table audit_chain rename column hash_alt to hash`;
      expect(lauf.status).toBe(0);
      expect(lauf.stderr).toContain("Der Kopf der Hash-Kette ließ sich nicht lesen, das Backup enthält keinen Prüfwert.");
      expect(existsSync(join(s.stand, "haben.sql.gz"))).toBe(true);
      expect(existsSync(join(s.stand, "pruefwert.txt"))).toBe(false);
    });

    it("liest ihn vor dem Dump, damit der Dump den Eintrag auch nach dem Einspielen enthält", () => {
      const s = neuerStand(arbeit);
      // Während des Dumps kommt ein Eintrag dazu
      programm(s.bin, "pg_dump", dumpErsatz(`psql -X -q -c "INSERT INTO contacts (name) VALUES ('Muster Fünf')"`));
      expect(ablegen(s).status).toBe(0);
      expect(parsePruefwert(readFileSync(join(s.stand, "pruefwert.txt"), "utf8"))).toEqual(kette[3]);
    });
  });

  describe("Test-Restore", () => {
    it("vergleicht jeden älteren Stand und nennt Anzahl und Tag des ältesten", () => {
      const s = standMitKette();
      weitererSnapshot(s, { id: "aaaa0001", zeit: "2024-12-31T03:15:00+01:00", pruefwert: datei(kette[0]) });
      weitererSnapshot(s, { id: "aaaa0002", zeit: "2026-11-30T03:15:00+01:00", pruefwert: datei(kette[1]) });
      weitererSnapshot(s, { id: "aaaa0003", zeit: "2026-12-24T03:15:00+01:00", pruefwert: datei(kette[2]) });
      const lauf = pruefen(s);
      expect(lauf.stderr).toBe("");
      expect(lauf.status).toBe(0);
      expect(zusammenfassung(lauf)).toBe(
        `1 Tabellen, Kette bis Nr. ${kette[3].seq} geprüft und gleich der laufenden Datenbank und 3 älteren Ständen seit 31.12.2024`,
      );
    });

    it("schlägt fehl, wenn ein älterer Stand einen anderen Hash trägt, und nennt Stand, Tag und Nummer", () => {
      const s = standMitKette();
      weitererSnapshot(s, { id: "aaaa0001", zeit: "2025-12-31T03:15:00+01:00", pruefwert: datei(kette[0]) });
      weitererSnapshot(s, { id: "aaaa0002", zeit: "2026-12-24T03:15:00+01:00", pruefwert: datei(anderer(kette[2])) });
      const lauf = pruefen(s);
      expect(lauf.status).toBe(1);
      expect(lauf.stderr).toContain(
        `Die laufende Hash-Kette passt nicht zu 1 von 2 älteren Ständen: aaaa0002 vom 24.12.2026 (Eintrag Nr. ${kette[2].seq} hat einen anderen Hash).`,
      );
      expect(lauf.stderr).not.toContain("aaaa0001");
      // Daran erkennt die App den Fall und verlinkt die Anleitung (BackupCard)
      expect(vergleichWeichtAb({ message: lauf.stderr.trim() })).toBe(true);
    });

    it("schlägt fehl, wenn der Eintrag eines älteren Stands in der laufenden Datenbank fehlt", () => {
      const s = standMitKette();
      weitererSnapshot(s, { id: "aaaa0001", zeit: "2026-12-24T03:15:00+01:00", pruefwert: datei({ seq: 999_999, hash: kette[0].hash }) });
      const lauf = pruefen(s);
      expect(lauf.status).toBe(1);
      expect(lauf.stderr).toContain("aaaa0001 vom 24.12.2026 (Eintrag Nr. 999999 fehlt)");
    });

    it("nennt bei vielen abweichenden Ständen die ersten drei, damit die Meldung im Status nicht abgeschnitten wird", () => {
      const s = standMitKette();
      for (let tag = 1; tag <= 5; tag++) {
        weitererSnapshot(s, { id: `aaaa000${tag}`, zeit: `2026-12-0${tag}T03:15:00+01:00`, pruefwert: datei(anderer(kette[0])) });
      }
      const lauf = pruefen(s);
      expect(lauf.status).toBe(1);
      const meldung = lauf.stderr.trim().split("\n").at(-1)!;
      expect(meldung).toContain("passt nicht zu 5 von 5 älteren Ständen: aaaa0001 ");
      expect(meldung).toContain("aaaa0003 ");
      expect(meldung).not.toContain("aaaa0004");
      // Das Backup-Image kürzt die Meldung im Status auf 500 Zeichen
      expect(meldung.length).toBeLessThan(400);
    });

    it("überspringt Stände ohne Prüfwert und zählt sie", () => {
      const s = standMitKette();
      weitererSnapshot(s, { id: "aaaa0001", zeit: "2025-12-31T03:15:00+01:00" });
      weitererSnapshot(s, { id: "aaaa0002", zeit: "2026-11-30T03:15:00+01:00" });
      weitererSnapshot(s, { id: "aaaa0003", zeit: "2026-12-24T03:15:00+01:00", pruefwert: datei(kette[2]) });
      const lauf = pruefen(s);
      expect(lauf.stderr).toBe("");
      expect(lauf.status).toBe(0);
      expect(zusammenfassung(lauf)).toMatch(/ und 1 älteren Stand seit 24\.12\.2026 \(2 ohne Prüfwert\)$/);
    });

    it("besteht, wenn noch kein älterer Stand einen Prüfwert trägt, und sagt es", () => {
      const ohne = standMitKette();
      weitererSnapshot(ohne, { id: "aaaa0001", zeit: "2026-12-24T03:15:00+01:00" });
      const erster = standMitKette();
      for (const s of [ohne, erster]) {
        const lauf = pruefen(s);
        expect(lauf.stderr).toBe("");
        expect(lauf.status).toBe(0);
        expect(zusammenfassung(lauf)).toMatch(/gleich der laufenden Datenbank, noch kein älterer Stand mit Prüfwert$/);
      }
    });

    it("vergleicht nur ältere Stände derselben Instanz", () => {
      const s = standMitKette();
      const fremd = datei(anderer(kette[0]));
      weitererSnapshot(s, { id: "aaaa0001", zeit: "2026-12-24T03:15:00+01:00", pruefwert: datei(kette[2]) });
      // Andere Instanz im selben Repository, verworfener Stand mit eigenem Tag, jünger als der geprüfte
      weitererSnapshot(s, { id: "bbbb0001", zeit: "2026-12-23T03:15:00+01:00", host: "haben-test", pruefwert: fremd });
      weitererSnapshot(s, { id: "bbbb0002", zeit: "2026-12-23T03:15:00+01:00", tags: ["haben-verworfen"], pruefwert: fremd });
      weitererSnapshot(s, { id: "bbbb0003", zeit: "2026-12-26T03:15:00+01:00", pruefwert: fremd });
      const lauf = pruefen(s);
      expect(lauf.stderr).toBe("");
      expect(zusammenfassung(lauf)).toMatch(/ und 1 älteren Stand seit 24\.12\.2026$/);
    });

    it("schlägt fehl, wenn ein Stand keinen Prüfwert hat, ein älterer aber schon", () => {
      const mitte = standMitKette();
      weitererSnapshot(mitte, { id: "aaaa0001", zeit: "2026-12-22T03:15:00+01:00", pruefwert: datei(kette[1]) });
      weitererSnapshot(mitte, { id: "aaaa0002", zeit: "2026-12-23T03:15:00+01:00" });
      const lauf = pruefen(mitte);
      expect(lauf.status).toBe(1);
      expect(lauf.stderr).toContain("Ohne Prüfwert, obwohl ältere Stände einen haben: aaaa0002 vom 23.12.2026.");

      const geprueft = standMitKette({ pruefwert: false });
      weitererSnapshot(geprueft, { id: "aaaa0001", zeit: "2026-12-22T03:15:00+01:00", pruefwert: datei(kette[1]) });
      const zweiter = pruefen(geprueft);
      expect(zweiter.status).toBe(1);
      expect(zweiter.stderr).toContain(`Ohne Prüfwert, obwohl ältere Stände einen haben: ${GEPRUEFT} (geprüfter Stand).`);
    });

    it("nennt mehrere Stände ohne Prüfwert in einem Lauf, die ersten drei mit Kennung", () => {
      const s = standMitKette({ pruefwert: false });
      weitererSnapshot(s, { id: "aaaa0001", zeit: "2026-12-20T03:15:00+01:00", pruefwert: datei(kette[1]) });
      weitererSnapshot(s, { id: "aaaa0002", zeit: "2026-12-21T03:15:00+01:00" });
      weitererSnapshot(s, { id: "aaaa0003", zeit: "2026-12-22T03:15:00+01:00" });
      weitererSnapshot(s, { id: "aaaa0004", zeit: "2026-12-23T03:15:00+01:00" });
      weitererSnapshot(s, { id: "aaaa0005", zeit: "2026-12-24T03:15:00+01:00" });
      const lauf = pruefen(s);
      expect(lauf.status).toBe(1);
      expect(lauf.stderr).toContain(
        "Ohne Prüfwert, obwohl ältere Stände einen haben: aaaa0002 vom 21.12.2026, aaaa0003 vom 22.12.2026, aaaa0004 vom 23.12.2026 und 2 weitere.",
      );
      expect(vergleichWeichtAb({ message: lauf.stderr })).toBe(true);
    });

    it("Angriff: Fehlt dem Dump die Prüffunktion, entfällt der Vergleich mit älteren Ständen nicht", () => {
      const s = standMitKette({ funktion: "umbenannt" });
      weitererSnapshot(s, { id: "aaaa0001", zeit: "2026-12-24T03:15:00+01:00", pruefwert: datei(kette[2]) });
      const lauf = pruefen(s);
      expect(lauf.status).toBe(1);
      expect(lauf.stderr).toContain("Dem Dump fehlt die Prüfung der Hash-Kette, ältere Stände haben einen Prüfwert.");
    });

    it("ordnet Stände nach dem Zeitpunkt und nicht nach der Ortszeit", () => {
      const s = standMitKette();
      // 03:20 Uhr in +02:00 ist vor 03:15 Uhr in +01:00, der Zeit des geprüften Stands
      weitererSnapshot(s, { id: "aaaa0001", zeit: "2026-12-25T03:20:00+02:00", pruefwert: datei(kette[2]) });
      // 21:10 Uhr in -05:00 ist 03:10 Uhr, 21:20 Uhr dagegen 03:20 Uhr und damit jünger
      weitererSnapshot(s, { id: "aaaa0002", zeit: "2026-12-24T21:10:00-05:00", pruefwert: datei(kette[2]) });
      weitererSnapshot(s, { id: "aaaa0003", zeit: "2026-12-24T21:20:00-05:00", pruefwert: datei(kette[2]) });
      expect(zusammenfassung(pruefen(s))).toMatch(/ und 2 älteren Ständen seit 25\.12\.2026$/);
    });

    it("schlägt fehl, wenn die Datei in einem Stand keinen Prüfwert enthält", () => {
      const s = standMitKette();
      weitererSnapshot(s, { id: "aaaa0001", zeit: "2026-12-24T03:15:00+01:00", pruefwert: "Nr. 1; DROP TABLE audit_log · abc\n" });
      const lauf = pruefen(s);
      expect(lauf.status).toBe(1);
      expect(lauf.stderr).toContain("pruefwert.txt im Stand aaaa0001 vom 24.12.2026 enthält keinen Prüfwert.");
    });

    it("liest einen Stand noch einmal, wenn das Repository beim ersten Versuch gesperrt war", () => {
      const s = standMitKette();
      weitererSnapshot(s, { id: "aaaa0001", zeit: "2026-12-24T03:15:00+01:00", pruefwert: datei(kette[2]) });
      const gesperrt = join(s.bin, "gesperrt");
      writeFileSync(gesperrt, "");
      // restic dump wartet nicht auf eine fremde Sperre (Exit 11), restic ls mit --retry-lock schon
      programm(
        s.bin,
        "backup-datei",
        `#!/bin/sh\n[ ! -e "${gesperrt}" ] || { rm "${gesperrt}"; echo "unable to create lock in backend" >&2; exit 11; }\nexec restic dump "$BACKUP_SNAPSHOT" "$1"\n`,
      );
      expect(zusammenfassung(pruefen(s))).toMatch(/ und 1 älteren Stand seit 24\.12\.2026$/);
    });

    it("schlägt fehl, wenn sich ein Stand nicht lesen lässt, statt ihn als Stand ohne Prüfwert zu zählen", () => {
      const s = standMitKette();
      weitererSnapshot(s, { id: "aaaa0001", zeit: "2026-12-24T03:15:00+01:00", pruefwert: datei(kette[2]) });
      rmSync(join(s.repository, "aaaa0001"), { recursive: true });
      const lauf = pruefen(s);
      expect(lauf.status).toBe(1);
      expect(lauf.stderr).toContain("Stand aaaa0001 vom 24.12.2026 ließ sich nicht lesen.");
    });

    it("schlägt fehl, wenn die Datei im Stand liegt, sich aber nicht lesen lässt", () => {
      const s = standMitKette();
      weitererSnapshot(s, { id: "aaaa0001", zeit: "2026-12-24T03:15:00+01:00", pruefwert: datei(kette[2]) });
      programm(s.bin, "backup-datei", "#!/bin/sh\necho 'ciphertext verification failed' >&2\nexit 1\n");
      const lauf = pruefen(s);
      expect(lauf.status).toBe(1);
      expect(lauf.stderr).toContain("ciphertext verification failed");
      expect(lauf.stderr).toContain("Stand aaaa0001 vom 24.12.2026 ließ sich nicht lesen.");
    });

    it("schlägt fehl, wenn sich die Liste der Stände nicht lesen lässt", () => {
      const s = standMitKette();
      programm(s.bin, "restic", "#!/bin/sh\nexit 1\n");
      const lauf = pruefen(s);
      expect(lauf.status).toBe(1);
      expect(lauf.stderr).toContain("Die Liste der älteren Stände ließ sich nicht lesen.");
    });

    it("vergleicht auch einen Stand mit weiteren Tags", () => {
      const s = standMitKette();
      weitererSnapshot(s, { id: "aaaa0001", zeit: "2026-12-24T03:15:00+01:00", tags: ["vor-update", "haben"], pruefwert: datei(kette[2]) });
      expect(zusammenfassung(pruefen(s))).toMatch(/ und 1 älteren Stand seit 24\.12\.2026$/);
    });
  });
});
