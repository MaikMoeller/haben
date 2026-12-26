import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: async () => {} }) }));

const { NurPasskey } = await import("./NurPasskey.tsx");

type Props = Parameters<typeof NurPasskey>[0];
const render = (props: Partial<Props>) =>
  renderToStaticMarkup(
    createElement(NurPasskey, { passkeys: 2, nurPasskey: false, mitPasskey: true, role: "inhaber", busy: false, run: async () => true, ...props }),
  );
const knopf = (html: string, name: string) => html.match(new RegExp(`<button[^>]*>${name}</button>`))?.[0];

describe("Nur mit Passkey anmelden (#2280)", () => {
  it("rät mit zu wenigen Passkeys zuerst zu weiteren, der Knopf ist gesperrt und nennt den Grund", () => {
    for (const [passkeys, satz] of [
      [0, "Lege zwei Passkeys an"],
      [1, "Lege einen weiteren Passkey an"],
    ] as const) {
      const html = render({ passkeys });
      expect(html).toContain(satz);
      const button = knopf(html, "Nur mit Passkey anmelden");
      expect(button).toContain("disabled");
      const id = button?.match(/aria-describedby="([^"]+)"/)?.[1];
      expect(html).toContain(`id="${id}"`);
    }
  });

  it("aus einer Sitzung mit Passwort verlangt er erst eine Anmeldung per Passkey", () => {
    const html = render({ passkeys: 2, mitPasskey: false });
    expect(html).toContain("Melde dich einmal mit einem Passkey an");
    expect(knopf(html, "Nur mit Passkey anmelden")).toContain("disabled");
    expect(knopf(html, "Abmelden und mit Passkey anmelden")).not.toContain("disabled");
    expect(knopf(render({ passkeys: 2 }), "Abmelden und mit Passkey anmelden")).toBeUndefined();
  });

  it("ab zwei Passkeys rät er zum Abschalten, der Knopf geht", () => {
    const html = render({ passkeys: 2 });
    expect(html).toContain("nur so sicher wie das Passwort");
    expect(knopf(html, "Nur mit Passkey anmelden")).not.toContain("disabled");
  });

  it("eingeschaltet: Zustand, Notausgang je Rolle und Wiederzulassen statt Hinweis", () => {
    const inhaber = render({ nurPasskey: true });
    expect(inhaber).toContain("Abgeschaltet: Du meldest dich nur mit Passkey an.");
    expect(inhaber).toContain("local-owner.ts");
    expect(knopf(inhaber, "Passwort wieder zulassen")).toBeDefined();
    expect(inhaber).not.toContain("Nur mit Passkey anmelden</button>");
    expect(render({ nurPasskey: true, role: "steuerberatung" })).toContain(
      "lässt ein Inhaber das Passwort unter Einstellungen › Sicherheit wieder zu oder schickt dir einen Link für ein neues",
    );
  });
});
