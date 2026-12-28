import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../server/functions/sevdesk-textbausteine.ts", () => ({ takeOverSevdeskTextBlockList: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => createElement("a", { href: to }, children),
  useRouter: () => ({ invalidate: () => Promise.resolve() }),
}));

import { resultNotice, SevdeskTextBlocks } from "./SevdeskTextBlocks.tsx";

type Props = Parameters<typeof SevdeskTextBlocks>[0];
type Row = Props["rows"][number];

const zeile = (over: Partial<Row>): Row => ({
  externalId: "1",
  name: "Rechnung Kopf",
  kind: "kopf",
  objectType: "Rechnung",
  main: false,
  text: "Guten Tag",
  placeholders: [],
  status: "neu",
  grund: null,
  ...over,
});
const text = (props: Partial<Props>) =>
  renderToStaticMarkup(createElement(SevdeskTextBlocks, { rows: [zeile({})], importing: false, sicherung: false, ...props }))
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");

describe("Kopf- und Fußtexte aus sevDesk (#3775)", () => {
  it("nennt eine Vorlage ohne Text „Nicht nötig“ und eine, die nicht passt, „Von Hand“", () => {
    const leer = text({ rows: [zeile({ text: "", status: "ausgeschlossen", grund: "Text fehlt" })] });
    expect(leer).toContain("Nicht nötig Text fehlt");
    expect(leer).not.toContain("Von Hand");
    const zuLang = text({ rows: [zeile({ text: "x".repeat(2001), status: "ausgeschlossen", grund: "Text länger als 2000 Zeichen" })] });
    expect(zuLang).toContain("Von Hand Text länger als 2000 Zeichen");
    expect(zuLang).not.toContain("Nicht nötig");
  });

  it("nennt beim Warten den Weg: Abruf mit Token oder Übernahme einer Sicherung", () => {
    expect(text({ importing: true })).toContain("sobald der Abruf aus sevDesk fertig ist");
    expect(text({ importing: true, sicherung: true })).toContain("sobald die Übernahme aus sevDesk fertig ist");
    expect(text({})).not.toContain("sobald");
  });

  it("meldet als Hinweis, dass nichts Neues entstand, wenn alles schon übernommen war", () => {
    expect([0, 1, 2].map((created) => resultNotice(created))).toEqual([
      { tone: "info", text: "Schon übernommen, nichts Neues angelegt.", fokus: true },
      { tone: "ok", text: "Ein Textbaustein angelegt.", fokus: true },
      { tone: "ok", text: "2 Textbausteine angelegt.", fokus: true },
    ]);
  });
});
