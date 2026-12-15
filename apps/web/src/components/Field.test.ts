import { type ComponentProps, createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Combobox } from "./Combobox.tsx";
import { Field, type FieldControlProps } from "./Field.tsx";

const input = (control: FieldControlProps) => createElement("input", control);

/** Rendert das Feld und liest die Verknüpfungen aus dem HTML; ein DOM braucht die Prüfung nicht */
function render(props: Omit<ComponentProps<typeof Field>, "label" | "children">, control: (control: FieldControlProps) => ReactNode = input) {
  const html = renderToStaticMarkup(createElement(() => Field({ label: "IBAN", ...props, children: control })));
  const attribute = (tag: string, name: string) => new RegExp(`<${tag}[^>]*\\s${name}="([^"]*)"`).exec(html)?.[1];
  return {
    html,
    labelFor: attribute("label", "for"),
    controlId: attribute("input", "id"),
    describedBy: attribute("input", "aria-describedby"),
    invalid: attribute("input", "aria-invalid"),
    hintId: /id="([^"]*)" class="field-hint"/.exec(html)?.[1],
    errorId: /id="([^"]*)" class="field-error"/.exec(html)?.[1],
  };
}

describe("Field", () => {
  it("verbindet den Feldnamen über for und id mit dem Feld", () => {
    const { html, labelFor, controlId } = render({});
    expect(labelFor).toBeTruthy();
    expect(labelFor).toBe(controlId);
    expect(html).toContain(`<label id="${controlId}-label" class="field-label"`);
  });

  it("hält Hinweis und Feld aus dem label heraus: Nur der Feldname klickt, der Hinweis zählt nicht zum Namen", () => {
    const { html } = render({ hint: "Nur deutsche Konten" });
    expect(html).toMatch(/^<div class="field">/);
    expect(/<label[^>]*>(.*?)<\/label>/.exec(html)?.[1]).toBe("IBAN");
  });

  it("setzt ohne Hinweis und Fehler weder aria-describedby noch aria-invalid", () => {
    const { describedBy, invalid } = render({});
    expect(describedBy).toBeUndefined();
    expect(invalid).toBeUndefined();
  });

  it("verweist mit aria-describedby auf den Hinweis", () => {
    const { describedBy, hintId, invalid } = render({ hint: "Nur deutsche Konten" });
    expect(hintId).toBeTruthy();
    expect(describedBy).toBe(hintId);
    expect(invalid).toBeUndefined();
  });

  it("markiert einen Fehler mit aria-invalid und verweist auf die Meldung", () => {
    const { describedBy, errorId, invalid } = render({ error: "Prüfziffer stimmt nicht" });
    expect(errorId).toBeTruthy();
    expect(describedBy).toBe(errorId);
    expect(invalid).toBe("true");
  });

  it("nennt den Fehler zuerst, wie er zu sehen ist, dann den Hinweis von außerhalb, zuletzt den eigenen (#3147)", () => {
    const { describedBy, hintId, errorId } = render({ describedBy: "gemeinsam", hint: "Nur deutsche Konten", error: "Prüfziffer stimmt nicht" });
    expect(describedBy).toBe(`${errorId} gemeinsam ${hintId}`);
  });

  it("zeigt den Fehler direkt unter dem Feld, den Hinweis darunter", () => {
    const { html } = render({ hint: "Mindestens 12 Zeichen", error: "Das Passwort braucht mindestens 12 Zeichen." });
    expect(html).toMatch(/<input[^>]*><span[^>]*class="field-error"[^>]*>[^<]*<\/span><span[^>]*class="field-hint"/);
  });

  it("zeigt leere Hinweise nicht und verweist nicht auf sie", () => {
    const { html, describedBy } = render({ hint: "", error: "" });
    expect(html).not.toContain("field-hint");
    expect(html).not.toContain("field-error");
    expect(describedBy).toBeUndefined();
  });

  it("lässt eigene Eigenschaften des Felds unberührt", () => {
    const { html } = render({}, (control) => createElement("select", { ...control, name: "land" }));
    expect(html).toContain('name="land"');
    expect(html).toContain("<select");
  });

  it("gibt className und style an die Hülle weiter", () => {
    const { html } = render({ className: "breit", style: { gridColumn: "1 / -1" } });
    expect(html).toMatch(/^<div class="field breit" style="grid-column:1 \/ -1;">/);
  });

  it("nimmt den Feldnamen mit hideLabel aus dem Bild, ohne ihn vom Feld zu lösen", () => {
    const { html, labelFor, controlId } = render({ hideLabel: true });
    expect(html).toContain(`<label id="${controlId}-label" class="field-label visually-hidden"`);
    expect(labelFor).toBe(controlId);
  });

  it("meldet einen Fehler nur auf Wunsch als Alert", () => {
    expect(render({ error: "Fehlt" }).html).not.toContain('role="alert"');
    expect(render({ error: "Fehlt", announceError: true }).html).toContain('class="field-error" role="alert"');
  });

  it("hält für einen Fehler nach einer Auswahl die höfliche Live-Region leer bereit, ohne das Feld als ungültig zu markieren", () => {
    const leer = render({ announceError: "polite" });
    expect(leer.html).toMatch(/<span[^>]*aria-live="polite"[^>]*><\/span>/);
    expect(leer.describedBy).toBeUndefined();
    expect(leer.invalid).toBeUndefined();

    const meldung = render({ announceError: "polite", error: "Bestätigung fehlt." });
    expect(meldung.html).toContain('class="field-error" aria-live="polite">Bestätigung fehlt.</span>');
    expect(meldung.html).not.toContain('role="alert"');
    expect(meldung.describedBy).toBe(meldung.errorId);
    expect(meldung.invalid).toBe("true");
  });

  describe("announceHint (#3156)", () => {
    it("hält den Platz für den Hinweis leer bereit, als Live-Region, ohne auf ihn zu verweisen", () => {
      const { html, hintId, describedBy } = render({ announceHint: true });
      expect(hintId).toBeTruthy();
      // Ohne role="status": Die Rolle trägt im Formular die Meldung nach dem Speichern, und die bleibt eindeutig
      expect(html).not.toContain("role=");
      expect(html).toContain(`<span id="${hintId}" class="field-hint" aria-live="polite"></span>`);
      expect(describedBy).toBeUndefined();
    });

    it("sagt einen Hinweis an und verweist auf ihn", () => {
      const { html, hintId, describedBy } = render({ hint: "Gilt nur mit Mandat.", announceHint: true });
      expect(html).toContain(`<span id="${hintId}" class="field-hint" aria-live="polite">Gilt nur mit Mandat.</span>`);
      expect(describedBy).toBe(hintId);
    });

    it("nennt ohne Hinweis nur den Fehler, der leere Platz bleibt unter ihm", () => {
      const { html, hintId, errorId, describedBy } = render({ error: "Fehlt", announceHint: true });
      expect(describedBy).toBe(errorId);
      expect(html).toMatch(new RegExp(`class="field-error">Fehlt</span><span id="${hintId}" class="field-hint" aria-live="polite"></span>`));
    });

    it("ändert ohne die Option nichts: kein Platz ohne Hinweis, keine Rolle am Hinweis", () => {
      expect(render({}).html).not.toContain("field-hint");
      expect(render({ hint: "" }).html).not.toContain("field-hint");
      expect(render({ hint: "Nur deutsche Konten" }).html).not.toContain("aria-live");
    });
  });

  it("verbindet auch die Combobox mit Name, Hinweis und Fehler", () => {
    const { labelFor, controlId, describedBy, hintId, errorId, invalid } = render({ hint: "Suche nach Name", error: "Fehlt" }, (control) =>
      createElement(Combobox<string>, {
        ...control,
        value: "",
        onInput: () => {},
        search: () => ({ hits: [], total: 0 }),
        describe: (item) => ({ key: item, label: item }),
        onPick: () => {},
      }),
    );
    expect(labelFor).toBe(controlId);
    expect(describedBy).toBe(`${errorId} ${hintId}`);
    expect(invalid).toBe("true");
  });
});
