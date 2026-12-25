import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../server/functions/zugang.ts", () => ({ createPasswordLinkFn: vi.fn(), revokePasswordLinkFn: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: vi.fn() }) }));
const { menuPunkte, PasswortLink, ZugangZeile } = await import("./ZugangZeile.tsx");

type Props = Parameters<typeof ZugangZeile>[0];
const kanzlei: Props["account"] = {
  id: "stb",
  name: "Kanzlei Muster",
  email: "kanzlei@example.de",
  role: "steuerberatung",
  lockedAt: null,
  passwordLoginDisabledAt: null,
  createdAt: new Date("2026-11-01T10:00:00Z"),
  lastLoginAt: null,
};
const render = (props: Partial<Props>) =>
  renderToStaticMarkup(
    createElement(ZugangZeile, {
      account: kanzlei,
      eigener: false,
      link: undefined,
      gueltigStunden: 72,
      busy: false,
      run: async () => true,
      act: () => {},
      onLock: () => {},
      onRemove: () => {},
      ...props,
    }),
  );
const knoepfe = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(([, inhalt]) => inhalt!.replace(/<[^>]*>/g, ""));

/** Text des Elements mit dieser ID */
const textVon = (html: string, id: string) => html.match(new RegExp(`id="${id}"[^>]*>(.*?)</span>`))?.[1];

const leer = () => {};
const handler = { zulassen: leer, link: leer, sperren: leer, freigeben: leer, entfernen: leer };
const punkte = (account: Partial<Props["account"]>, link?: string, busy = false) =>
  menuPunkte({ ...kanzlei, ...account }, busy, { zulassen: "z", link }, handler).map(({ key, label, trenner, danger, disabled, beschreibung }) => ({
    key,
    label,
    trenner,
    danger,
    disabled,
    beschreibung,
  }));

describe("Link für ein neues Passwort unter Zugänge (#2300)", () => {
  it("jede Zeile hat nur das Menü ⋯ mit dem Namen des Zugangs, der eigene Zugang keins", () => {
    const html = render({});
    expect(knoepfe(html)).toEqual([""]);
    expect(html).toContain('aria-label="Aktionen für Kanzlei Muster"');
    expect(html).toContain('aria-haspopup="menu"');
    expect(knoepfe(render({ account: { ...kanzlei, role: "inhaber" } }))).toEqual([""]);
    expect(knoepfe(render({ account: { ...kanzlei, role: "inhaber" }, eigener: true }))).toEqual([]);
  });

  it("Punkte des Menüs je Zustand: Link nur ungesperrt, bei „nur Passkey“ zuerst Passwort zulassen, Entfernen nach einer Linie", () => {
    expect(punkte({}).map((p) => p.label)).toEqual(["Link für neues Passwort", "Sperren", "Entfernen"]);
    expect(punkte({ lockedAt: new Date() }).map((p) => p.label)).toEqual(["Freigeben", "Entfernen"]);
    expect(punkte({ passwordLoginDisabledAt: new Date() }).map((p) => p.label)).toEqual([
      "Passwort zulassen",
      "Link für neues Passwort",
      "Sperren",
      "Entfernen",
    ]);
    expect(punkte({}).find((p) => p.key === "entfernen")?.trenner).toBe(true);
    // Entfernen ist rot im Menü (DESIGN.md, Menüknopf)
    expect(punkte({}).find((p) => p.key === "entfernen")?.danger).toBe(true);
    expect(punkte({}, undefined, true).every((p) => p.disabled)).toBe(true);
  });

  it("ein anderer Inhaber lässt sich nur sperren und entfernen: sein Passwort setzt nur der Betreiber zurück (#3937)", () => {
    const inhaber = { role: "inhaber" as const };
    expect(punkte(inhaber).map((p) => p.label)).toEqual(["Sperren", "Entfernen"]);
    expect(punkte({ ...inhaber, passwordLoginDisabledAt: new Date() }).map((p) => p.label)).toEqual(["Sperren", "Entfernen"]);
    expect(punkte({ ...inhaber, lockedAt: new Date() }).map((p) => p.label)).toEqual(["Freigeben", "Entfernen"]);
  });

  it("die Punkte zeigen auf die Sätze: wann welcher der beiden hilft, und dass ein neuer Link den offenen ersetzt", () => {
    expect(punkte({}).find((p) => p.key === "link")?.beschreibung).toBeUndefined();
    expect(punkte({}, "l").find((p) => p.key === "link")?.beschreibung).toBe("l");
    const nurPasskey = punkte({ passwordLoginDisabledAt: new Date() }, "l");
    expect(nurPasskey.find((p) => p.key === "zulassen")?.beschreibung).toBe("z");
    expect(nurPasskey.find((p) => p.key === "link")?.beschreibung).toBe("z l");
    const html = render({ account: { ...kanzlei, passwordLoginDisabledAt: new Date() } });
    expect(html).toContain("Passwort zulassen gibt das bisherige Passwort wieder frei; weiß die Steuerberatung es nicht mehr, schick ihr einen Link");
  });

  it("zeigt einen offenen Link als Zustand mit Frist und Zurückziehen, aber nicht den Link selbst; gesperrt nicht mehr", () => {
    const html = render({ link: { expiresAt: new Date("2026-12-03T10:00:00Z") } });
    expect(html).toMatch(/class="status status-info status-inline">.*Link für neues Passwort offen/);
    expect(html).toContain("gültig bis 03.12.2026, 11:00; ein neuer Link ersetzt ihn.");
    expect(knoepfe(html)).toEqual(["", "Zurückziehen"]);
    expect(html).toContain('aria-label="Link für Kanzlei Muster zurückziehen"');
    expect(html).not.toContain("<input");
    // Der Inhaber hat keinen Link, ein gesperrter Zugang keinen offenen mehr
    expect(render({ account: { ...kanzlei, role: "inhaber" }, link: { expiresAt: new Date() } })).not.toContain("Zurückziehen");
    expect(render({ account: { ...kanzlei, lockedAt: new Date() }, link: { expiresAt: new Date() } })).not.toContain("Zurückziehen");
  });

  it("zeigt den eben erzeugten Link einmal zum Kopieren: Hinweis am Feld, erst Kopieren, dann Zurückziehen, Ansage vorbereitet", () => {
    const url = "http://localhost:3000/passwort-neu/abc";
    const html = renderToStaticMarkup(
      createElement(PasswortLink, {
        name: "Kanzlei Muster",
        expiresAt: new Date("2026-12-03T10:00:00Z"),
        url,
        gueltigStunden: 72,
        busy: false,
        feld: { current: null },
        beschreibungId: "beschreibung",
        onRevoke: () => {},
      }),
    );
    expect(html).toMatch(/<label[^>]*>Link für ein neues Passwort für Kanzlei Muster<\/label>/);
    expect(html).toContain(`readonly="" class="mono" value="${url}"`);
    const hinweis = html.match(/<input[^>]*aria-describedby="([^"]+)"/)?.[1];
    expect(html).toMatch(new RegExp(`id="${hinweis}"[^>]*><span id="beschreibung">Wird nur jetzt angezeigt, gültig bis 03.12.2026, 11:00\\.`));
    expect(textVon(html, "beschreibung")).toContain("er gilt einmal und 72 Stunden");
    expect(textVon(html, "beschreibung")).toContain("Ein neuer Link ersetzt ihn.");
    expect(knoepfe(html)).toEqual(["Link kopieren", "Zurückziehen"]);
    expect(html).toContain('<span role="status" class="visually-hidden"></span>');
  });
});
