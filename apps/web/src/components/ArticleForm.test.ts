import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ArticlePrefill } from "./ArticleForm.tsx";

vi.mock("../server/functions/articles.ts", () => ({ saveArticle: () => undefined }));
vi.mock("@tanstack/react-router", async (original) => ({ ...(await original<typeof import("@tanstack/react-router")>()), useRouter: () => ({}) }));
vi.mock("@tanstack/react-start", async (original) => ({ ...(await original<typeof import("@tanstack/react-start")>()), useServerFn: () => vi.fn() }));

const { ArticleForm } = await import("./ArticleForm.tsx");
const { imageInput } = await import("./ArticleImageField.tsx");

const formular = (prefill: ArticlePrefill) => renderToStaticMarkup(createElement(ArticleForm, { article: null, prefill, onDone: () => undefined }));

describe("Neuer Artikel aus einer Position (#3620)", () => {
  it("behält „Teils Arbeit“ mit dem Text aus der Position, auch solange er fehlt oder nicht lesbar ist", () => {
    for (const arbeitsanteil of ["", "abc", "60 %"]) {
      const html = formular({ description: "Rauchwarnmelder", arbeitskosten: true, arbeitsanteil });
      expect(html).toContain('<option value="teils" selected="">');
      expect(html.match(/<input[^>]*placeholder="60 % \/ 24 €"[^>]*>/)?.[0]).toContain(`value="${arbeitsanteil}"`);
    }
    expect(formular({ arbeitskosten: true, arbeitsanteil: null })).toContain('<option value="ja" selected="">');
    expect(formular({})).toContain('<option value="nein" selected="">');
  });
});

describe("Bild des Artikels beim Speichern (#3342)", () => {
  it("löscht nur nach „Bild entfernen“ und ersetzt nur mit einem neuen Bild", () => {
    expect(imageInput({ entfernt: false, fehler: null })).toBeUndefined();
    expect(imageInput({ entfernt: true, fehler: null })).toBeNull();
    expect(imageInput({ entfernt: false, neu: "data:image/png;base64,QUJD", fehler: null })).toBe("QUJD");
    expect(imageInput({ entfernt: true, neu: "data:image/png;base64,QUJD", fehler: null })).toBe("QUJD");
  });
});
