/**
 * deploy/eric-x86_64/einrichten.sh mit nachgebautem docker, QEMU, chroot und id: Der Pull des amd64-Images darf den lokalen
 * Tag der App nicht umbiegen, sonst startete die App auf arm64 danach das amd64-Image (#427). QEMU muss im leeren chroot
 * starten (#3421). chroot braucht root; die Nachbauten tun so, damit die Tests ohne root und auch auf macOS laufen.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SKRIPT = resolve(import.meta.dirname, "../../../deploy/eric-x86_64/einrichten.sh");
const IMAGE = "tristanteu/haben:9.9.9";

/**
 * docker-Ersatz: ein Tag als Datei, export liefert ein Wurzelverzeichnis mit Bun und worker.ts. Mit $FAKE_STATE/abbruch
 * bekommt das Skript beim Export ein SIGTERM, wie bei kill oder einer abgebrochenen SSH-Sitzung.
 */
const FAKE_DOCKER = `#!/bin/sh
state="$FAKE_STATE"
case "$1" in
  image) [ -f "$state/tag" ] && cat "$state/tag" || exit 1 ;;
  pull) printf 'sha256:amd64' >"$state/tag" ;;
  create) echo c1 ;;
  export) [ ! -f "$state/abbruch" ] || kill -TERM $PPID; tar -C "$state/rootfs" -c . ;;
  rm) ;;
  tag) printf '%s' "$2" >"$state/tag" ;;
  rmi) rm -f "$state/tag" ;;
  *) exit 2 ;;
esac
`;

const FAKE_QEMU = `#!/bin/sh
echo "qemu-x86_64 version 9.2.0"
`;

/**
 * chroot-Ersatz ohne Wechsel der Wurzel: hält fest, wo die Wurzel liegt und was darin ist, und startet das Programm
 * daraus. Der Start scheitert wie bei coreutils mit $FAKE_STATE/dynamisch, als fehlte der Lader (ENOENT, Exit 127), und
 * mit $FAKE_STATE/noexec, als läge die Wurzel auf einem Dateisystem mit noexec (EACCES, Exit 126).
 */
const FAKE_CHROOT = `#!/bin/sh
printf '%s\\n' "$1" >"$FAKE_STATE/chroot-wurzel"
ls -A "$1" >"$FAKE_STATE/chroot-inhalt"
if [ -f "$FAKE_STATE/noexec" ]; then echo "chroot: failed to run command '$2': Permission denied" >&2; exit 126; fi
if [ -f "$FAKE_STATE/dynamisch" ]; then echo "chroot: failed to run command '$2': No such file or directory" >&2; exit 127; fi
wurzel=$1
shift
exec "$wurzel$@"
`;

/** id-Ersatz: root, außer $FAKE_STATE/uid nennt eine andere Nummer */
const FAKE_ID = `#!/bin/sh
if [ -f "$FAKE_STATE/uid" ]; then cat "$FAKE_STATE/uid"; else echo 0; fi
`;

let dir: string;

/** Die Doku ruft das Skript mit sh auf: auf macOS bash, unter Debian und Ubuntu dash */
const SHELLS = ["/bin/sh", "/bin/dash"].filter((shell) => existsSync(shell));

/**
 * PATH, Ziel und Shell ersetzbar. TMPDIR zeigt in das Testverzeichnis, damit eine Prüfung dort auffiele (das Skript soll
 * es meiden).
 */
function einrichten({ path = `${join(dir, "bin")}:/usr/bin:/bin`, ziel = join(dir, "ziel"), shell = "/bin/sh" } = {}): {
  status: number | null;
  stderr: string;
} {
  const result = spawnSync(shell, [SKRIPT, "9.9.9", ziel], {
    env: { PATH: path, FAKE_STATE: dir, QEMU: join(dir, "bin", "qemu-x86_64"), TMPDIR: join(dir, "tmp") },
    encoding: "utf8",
  });
  return { status: result.status, stderr: result.stderr };
}

/** Ziel und Prüfverzeichnisse im Testverzeichnis */
function neben(): string[] {
  return readdirSync(dir).filter((name) => name === "ziel" || name.includes("qemu-probe"));
}

/** Abgebrochen, bevor ein Image geladen oder etwas angelegt wurde */
function nichtsAngefasst() {
  expect(readFileSync(join(dir, "tag"), "utf8")).toBe("sha256:arm64");
  expect(neben()).toEqual([]);
  expect(readdirSync(join(dir, "tmp"))).toEqual([]);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "haben-einrichten-"));
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, "tmp"));
  for (const [name, skript] of Object.entries({ docker: FAKE_DOCKER, "qemu-x86_64": FAKE_QEMU, chroot: FAKE_CHROOT, id: FAKE_ID })) {
    writeFileSync(join(dir, "bin", name), skript);
    chmodSync(join(dir, "bin", name), 0o755);
  }
  const root = join(dir, "rootfs");
  mkdirSync(join(root, "usr/local/bin"), { recursive: true });
  mkdirSync(join(root, "app/packages/elster/src"), { recursive: true });
  writeFileSync(join(root, "usr/local/bin/bun"), "");
  chmodSync(join(root, "usr/local/bin/bun"), 0o755);
  writeFileSync(join(root, "app/packages/elster/src/worker.ts"), "");
  writeFileSync(join(root, "app/package.json"), '{\n  "version": "9.9.9",\n}\n');
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe(`einrichten.sh (${IMAGE})`, () => {
  it("lässt den Tag auf dem Image der App, wenn es vorher schon da war", () => {
    writeFileSync(join(dir, "tag"), "sha256:arm64");

    const { status, stderr } = einrichten();

    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(readFileSync(join(dir, "tag"), "utf8")).toBe("sha256:arm64");
    expect(existsSync(join(dir, "ziel", "root", "app", "packages", "elster", "src", "worker.ts"))).toBe(true);
  });

  it("entfernt den Tag wieder, wenn es das Image vorher nicht gab", () => {
    const { status } = einrichten();

    expect(status).toBe(0);
    expect(existsSync(join(dir, "tag"))).toBe(false);
    expect(existsSync(join(dir, "ziel", "worker.sh"))).toBe(true);
  });

  it("startet QEMU zur Prüfung allein in einem leeren chroot über dem neuen Ziel, nicht in TMPDIR, und räumt ihn weg", () => {
    const { status } = einrichten();

    expect(status).toBe(0);
    expect(readFileSync(join(dir, "chroot-inhalt"), "utf8")).toBe("qemu-x86_64\n");
    const wurzel = readFileSync(join(dir, "chroot-wurzel"), "utf8").trimEnd();
    expect(dirname(wurzel)).toBe(dir);
    expect(basename(wurzel)).toMatch(/^\.haben-qemu-probe\.\w{6}$/);
    expect(neben()).toEqual(["ziel"]);
    expect(readdirSync(join(dir, "tmp"))).toEqual([]);
  });

  it("prüft bei einem erneuten Lauf im vorhandenen Ziel, auf dessen Dateisystem QEMU läuft", () => {
    expect(einrichten().status).toBe(0);

    const { status } = einrichten();

    expect(status).toBe(0);
    expect(dirname(readFileSync(join(dir, "chroot-wurzel"), "utf8").trimEnd())).toBe(join(dir, "ziel"));
    expect(readdirSync(join(dir, "ziel")).sort()).toEqual(["qemu-x86_64", "root", "worker.sh"]);
  });

  it("legt ein Ziel in einem Ordner an, den es noch nicht gibt", () => {
    const { status } = einrichten({ ziel: join(dir, "neu", "ziel") });

    expect(status).toBe(0);
    expect(existsSync(join(dir, "neu", "ziel", "worker.sh"))).toBe(true);
    expect(readdirSync(join(dir, "neu"))).toEqual(["ziel"]);
    expect(neben()).toEqual([]);
  });

  it("legt keinen Ordner über dem Ziel an, wenn QEMU die Prüfung nicht besteht", () => {
    writeFileSync(join(dir, "tag"), "sha256:arm64");
    writeFileSync(join(dir, "dynamisch"), "");

    const { status } = einrichten({ ziel: join(dir, "neu", "ziel") });

    expect(status).toBe(1);
    expect(existsSync(join(dir, "neu"))).toBe(false);
    nichtsAngefasst();
  });

  it.each(SHELLS)("räumt das Prüfverzeichnis auch weg, wenn das Skript beim Kopieren von QEMU ein SIGTERM bekommt (%s)", (shell) => {
    writeFileSync(join(dir, "tag"), "sha256:arm64");
    // wie kill oder (mit HUP) eine abgebrochene SSH-Sitzung, während cp auf eine langsame SD-Karte schreibt
    writeFileSync(join(dir, "bin", "cp"), '#!/bin/sh\nkill -TERM $PPID\nexec /bin/cp "$@"\n');
    chmodSync(join(dir, "bin", "cp"), 0o755);

    einrichten({ shell });

    nichtsAngefasst();
  });

  it.each(SHELLS)("setzt den Tag auch zurück, wenn das Skript nach dem Pull ein SIGTERM bekommt (%s)", (shell) => {
    writeFileSync(join(dir, "tag"), "sha256:arm64");
    writeFileSync(join(dir, "abbruch"), "");

    const { status } = einrichten({ shell });

    expect(status).not.toBe(0);
    expect(readFileSync(join(dir, "tag"), "utf8")).toBe("sha256:arm64");
  });

  it("räumt das Prüfverzeichnis auch weg, wenn das Kopieren von QEMU scheitert", () => {
    writeFileSync(join(dir, "tag"), "sha256:arm64");
    // cp wie bei vollem Dateisystem: Teil der Datei geschrieben, dann ENOSPC (Meldung von coreutils)
    writeFileSync(join(dir, "bin", "cp"), '#!/bin/sh\nhead -c 4 "$1" >"$2"\necho "cp: write error: No space left on device" >&2\nexit 1\n');
    chmodSync(join(dir, "bin", "cp"), 0o755);

    const { status } = einrichten();

    expect(status).toBe(1);
    nichtsAngefasst();
  });

  it("hält ein QEMU, das am Ziel nicht ausführbar ist (noexec), nicht für dynamisch gebaut", () => {
    writeFileSync(join(dir, "tag"), "sha256:arm64");
    writeFileSync(join(dir, "noexec"), "");

    const { status, stderr } = einrichten();

    expect(status).toBe(1);
    expect(stderr).toBe(
      `Fehler: ${join(dir, "bin", "qemu-x86_64")} startet in ${dir} nicht (chroot: failed to run command '/qemu-x86_64': Permission denied); dort muss es ausführbar sein, ohne noexec\n`,
    );
    nichtsAngefasst();
  });

  it("verlangt chroot im PATH, statt QEMU für dynamisch gebaut zu halten", () => {
    writeFileSync(join(dir, "tag"), "sha256:arm64");
    rmSync(join(dir, "bin", "chroot"));

    // Nur die Nachbauten: /usr/sbin, wo chroot meist liegt, fehlt wie nach su ohne „-“
    const { status, stderr } = einrichten({ path: join(dir, "bin") });

    expect(status).toBe(1);
    expect(stderr).toBe("Fehler: chroot nicht gefunden; mit sudo aufrufen, sonst fehlt /usr/sbin im PATH\n");
    nichtsAngefasst();
  });

  it("bricht vor dem Pull ab, wenn QEMU ohne die Bibliotheken des Hosts nicht startet", () => {
    writeFileSync(join(dir, "tag"), "sha256:arm64");
    writeFileSync(join(dir, "dynamisch"), "");

    const { status, stderr } = einrichten();

    expect(status).toBe(1);
    expect(stderr).toContain(
      "startet ohne die Bibliotheken des Hosts nicht (chroot: failed to run command '/qemu-x86_64': No such file or directory), ist also nicht statisch gebaut und liefe im Container nicht",
    );
    nichtsAngefasst();
  });

  it("lehnt QEMU vor Version 9 ab", () => {
    writeFileSync(join(dir, "tag"), "sha256:arm64");
    writeFileSync(join(dir, "bin", "qemu-x86_64"), '#!/bin/sh\necho "qemu-x86_64 version 8.2.2 (Debian 1:8.2.2+ds-0ubuntu1)"\n');

    const { status, stderr } = einrichten();

    expect(status).toBe(1);
    expect(stderr).toContain("ist Version 8; Bun braucht QEMU ab Version 9");
    nichtsAngefasst();
  });

  it("verlangt root, bevor es QEMU prüft oder ein Image lädt", () => {
    writeFileSync(join(dir, "tag"), "sha256:arm64");
    writeFileSync(join(dir, "uid"), "1000\n");

    const { status, stderr } = einrichten();

    expect(status).toBe(1);
    expect(stderr).toBe("Fehler: als root ausführen (sudo): die Prüfung von QEMU braucht chroot\n");
    expect(existsSync(join(dir, "chroot-inhalt"))).toBe(false);
    nichtsAngefasst();
  });
});
