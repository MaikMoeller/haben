import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { saveContactNote } from "../server/functions/contact-notes.ts";
import { type ContactNoteRow, ContactNotes } from "./ContactNotes.tsx";

type Absenden = (event: { preventDefault: () => void }) => void;
const absenden = vi.hoisted(() => [] as unknown[]);
vi.mock("../lib/felder-pruefen.ts", () => ({
  nachPruefung: (handler: unknown) => {
    absenden.push(handler);
    return undefined;
  },
}));

vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ invalidate: vi.fn() }),
  useLocation: () => "",
  useBlocker: () => ({ status: "idle" }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("../server/functions/contact-notes.ts", () => ({ saveContactNote: vi.fn(), deleteContactNoteFn: vi.fn() }));

const note = (over: Partial<ContactNoteRow> = {}): ContactNoteRow => ({
  id: "n1",
  text: "Rahmenvertrag bis 2027",
  createdAt: "2026-03-01T09:30:00.000Z",
  createdByName: "Lena Beispiel",
  updatedAt: null,
  updatedByName: null,
  source: null,
  ...over,
});
const html = (notes: ContactNoteRow[]) => renderToStaticMarkup(createElement(ContactNotes, { contactId: "k1", notes }));

describe("Notizen und Verlauf am Kontakt (#2378)", () => {
  it("steht eingeklappt und nennt in der Überschrift, wie viele Notizen es gibt", () => {
    expect(html([])).toContain("Notizen und Verlauf");
    expect(html([])).not.toMatch(/<details[^>]* open/);
    expect(html([])).toContain("Noch keine Notiz");
    expect(html([note()])).toContain("1 Notiz, zuletzt 01.03.2026");
    expect(html([note(), note({ id: "n2", createdAt: "2025-01-01T09:00:00.000Z" })])).toContain("2 Notizen, zuletzt 01.03.2026");
  });

  it("nennt Zeit und Autor, eine Änderung mit dem, der sie gemacht hat", () => {
    expect(html([note()])).toMatch(/01\.03\.2026, 10:30[^<]* · Lena Beispiel/);
    const geaendert = html([note({ updatedAt: "2026-03-02T09:30:00.000Z", updatedByName: "Ole Muster" })]);
    expect(geaendert).toMatch(/geändert 02\.03\.2026, 10:30[^<]* von Ole Muster/);
  });

  it("nennt bei einer übernommenen Notiz sevDesk statt dessen, der den Umzug gestartet hat", () => {
    const text = html([note({ source: "sevdesk" })]);
    expect(text).toContain("aus sevDesk");
    expect(text).not.toContain("Lena Beispiel");
  });

  it("gibt Text als Text aus, nie als HTML", () => {
    expect(html([note({ text: "<b>fett</b>" })])).toContain("&lt;b&gt;fett&lt;/b&gt;");
  });

  it("schickt die Notiz auch vor dem Laden des JavaScripts nicht als Teil der Adresse ab", () => {
    expect(html([])).toMatch(/<form[^>]* method="post"[^>]* aria-label="Neue Notiz"/);
  });

  it("speichert, ohne dass der Browser das Formular selbst abschickt und die Notiz in die Adresse schreibt", async () => {
    absenden.length = 0;
    html([]);
    const preventDefault = vi.fn();
    (absenden[0] as Absenden)({ preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(saveContactNote).toHaveBeenCalledWith({ data: { contactId: "k1", text: "" } }));
  });
});
