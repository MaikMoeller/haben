import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BackupCard } from "./BackupCard.tsx";

type Status = Parameters<typeof BackupCard>[0]["status"];

const at = new Date("2026-11-17T03:00:00Z");
const ok: Status = {
  state: "ok",
  overdue: false,
  lastBackup: { at, ok: true, snapshot: "4f2a9c1e", bytes: 48234496, message: "" },
  lastCheck: null,
  failed: [],
  target: null,
};

const render = (status: Status) => renderToStaticMarkup(createElement(BackupCard, { status }));

describe("BackupCard: Speicherort (#1331)", () => {
  it("lokales Verzeichnis mit Hinweis auf ein zweites System", () => {
    const html = render({ ...ok, target: { repository: "/backups", local: true } });
    expect(html).toContain("Speicherort");
    expect(html).toContain('Lokal · <span class="mono">/backups</span>');
    expect(html).toContain('href="https://haben.app/installation-backup.html#repository-auf-einem-zweiten-system"');
  });

  it("entferntes Repository ohne Hinweis", () => {
    const html = render({ ...ok, target: { repository: "sftp:backup.example:/srv/restic/haben", local: false } });
    expect(html).toContain('Extern · <span class="mono">sftp:backup.example:/srv/restic/haben</span>');
    expect(html).not.toContain("Zweites System einrichten");
  });

  // Bis zum ersten Lauf nach dem Update mit der Spalte target ist auch ein aktuelles Backup-Image noch ohne Ziel
  it("ohne eingetragenes Ziel: unbekannt bis zum nächsten Backup", () => {
    expect(render(ok)).toContain("Unbekannt: Das nächste Backup mit aktuellem Backup-Image trägt ihn ein");
  });

  it("ohne jeden Lauf keine Zeile Speicherort", () => {
    expect(render({ ...ok, state: "keins", lastBackup: null })).not.toContain("Speicherort");
  });
});

describe("BackupCard: Jahresarchive (#1093)", () => {
  const mit = (message: string) => render({ ...ok, lastBackup: { ...ok.lastBackup!, message } });

  it("sagt nach einem gelungenen Backup, dass Jahresarchive fehlen, und verlinkt die Anleitung", () => {
    const html = mit("3 Dateien · Jahresarchive fehlen oder sind unvollständig.");
    expect(html).toContain("Datenbank und Belege sind gesichert");
    expect(html).toContain('href="https://haben.app/installation-backup.html#jahresarchive-ohne-haben-lesen"');
  });

  it("ohne diesen Hinweis im letzten Backup steht nichts", () => {
    expect(mit("3 Dateien")).not.toContain("Jahresarchiv");
    expect(render({ ...ok, state: "keins", lastBackup: null })).not.toContain("Jahresarchiv");
  });
});

describe("BackupCard: ältere Stände weichen ab (#858)", () => {
  const gescheitert = (message: string) =>
    render({ ...ok, state: "fehler", failed: [{ kind: "restore_check", run: { at, ok: false, snapshot: "4f2a9c1e", bytes: null, message } }] });
  const anleitung = 'href="https://haben.app/installation-backup.html#wenn-der-vergleich-abweicht"';

  it("verlinkt bei einer Abweichung, was zu tun ist", () => {
    const html = gescheitert("Die laufende Hash-Kette passt nicht zu 1 von 9 älteren Ständen: 7c1f0b3e vom 20.12.2026 (Eintrag Nr. 4655 fehlt).");
    expect(html).toContain("Eintrag Nr. 4655 fehlt");
    expect(html).toContain(anleitung);
  });

  it("verlinkt die Anleitung auch, wenn ein Prüfwert oder die Prüfung der Kette fehlt", () => {
    for (const message of [
      "Ohne Prüfwert, obwohl ältere Stände einen haben: 7c1f0b3e vom 20.12.2026, 4f2a9c1e (geprüfter Stand).",
      "Dem Dump fehlt die Prüfung der Hash-Kette, ältere Stände haben einen Prüfwert.",
    ])
      expect(gescheitert(message), message).toContain(anleitung);
  });

  it("erkennt den Fall auch, wenn das Backup-Image andere Zeilen davor und dahinter meldet", () => {
    const davor = "HINT: Rebuild all objects in this database that use the default collation.";
    const danach = "Stand prüfen hat einen Fehler gemeldet (Snapshot 4f2a9c1e).";
    for (const message of [
      "Die laufende Hash-Kette passt nicht zu 1 von 9 älteren Ständen: 7c1f0b3e vom 20.12.2026 (Eintrag Nr. 4655 fehlt).",
      "Ohne Prüfwert, obwohl ältere Stände einen haben: 4f2a9c1e (geprüfter Stand).",
    ])
      expect(gescheitert(`${davor} ${message} ${danach}`), message).toContain(anleitung);
  });

  // DESIGN.md, Hinweis mit Aktion: neben dem Text, damit sie auch bei mehreren Kennungen sofort zu finden ist
  it("stellt die Anleitung als neutralen Knopf neben die Meldung", () => {
    const html = gescheitert("Die laufende Hash-Kette passt nicht zu 1 von 9 älteren Ständen: 7c1f0b3e vom 20.12.2026 (Eintrag Nr. 4655 fehlt).");
    expect(html).toContain('class="banner banner-danger banner-aktion" role="alert"');
    expect(html).toMatch(new RegExp(`Eintrag Nr\\. 4655 fehlt\\)\\.</span><a [^>]*${anleitung}`));
    expect(html).toMatch(/<a [^>]*class="btn btn-sm"[^>]*>Anleitung</);
  });

  it("grenzt den letzten Erfolg vom Fehlschlag darüber ab", () => {
    expect(render(ok)).toContain("Letztes erfolgreiches Backup");
    expect(render(ok)).toContain("Letzter erfolgreicher Test-Restore");
  });

  it("ohne Abweichung steht der Link nicht da", () => {
    expect(gescheitert("Der Dump aus Snapshot 4f2a9c1e ließ sich nicht einspielen.")).not.toContain(anleitung);
    expect(render(ok)).not.toContain(anleitung);
  });
});

/*
 * #1513, kleinere Stufe: die Seite erklärt die rclone-Konfiguration des Backup-Containers und sagt, ob das Ziel aus
 * dieser Datei kommt. Abschnitt und Wege selbst prüft backup-ziel.test.ts gegen deploy/backup/Containerfile; hier
 * steht, was in der Karte ankommt.
 */
describe("BackupCard: rclone-Konfiguration (#1513)", () => {
  it("nennt beide Wege zur Konfiguration und das Format des Ziels", () => {
    const html = render(ok);
    expect(html).toContain('<span class="mono">RCLONE_CONFIG</span>');
    expect(html).toContain('<span class="mono">/var/lib/haben-backup/rclone.conf</span>');
    expect(html).toContain('<span class="mono">rclone:onedrive:haben</span>');
    expect(html).toContain("hier erscheint keine davon");
  });

  it("Herkunft des Ziels aus einem Abschnitt der Datei", () => {
    const html = render({ ...ok, target: { repository: "rclone:onedrive:haben", local: false } });
    expect(html).toContain("Herkunft des Ziels");
    expect(html).toContain("Aus der rclone-Konfiguration, Abschnitt onedrive");
  });

  it("Abschnitt mit Leerzeichen wird genannt", () => {
    expect(render({ ...ok, target: { repository: "rclone:mein backup:haben", local: false } })).toContain(
      "Aus der rclone-Konfiguration, Abschnitt mein backup",
    );
  });

  it("Verbindungszeichenkette im Ziel braucht keine Datei", () => {
    expect(render({ ...ok, target: { repository: "rclone::webdav:haben", local: false } })).toContain(
      "Nicht aus einer Datei, die Verbindungszeichenkette bringt das Ziel selbst mit",
    );
  });

  it("Verzeichnis im Backup-Container ist keine Datei", () => {
    expect(render({ ...ok, target: { repository: "/backups", local: true } })).toContain("Nicht aus einer Datei, ein Verzeichnis im Backup-Container");
  });

  it("Ziel ohne rclone steht direkt im Backup-Container", () => {
    expect(render({ ...ok, target: { repository: "sftp:backup.example:/srv/restic/haben", local: false } })).toContain(
      "Nicht aus einer Datei, das Ziel steht als RESTIC_REPOSITORY im Backup-Container",
    );
  });

  it("Ziel unbekannt, solange kein Lauf eines eingetragen hat", () => {
    expect(render(ok)).toContain("Unbekannt bis zum nächsten Lauf mit aktuellem Backup-Image");
  });
});
