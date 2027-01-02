import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { Preview } from "./CsvPreviewCard.tsx";

vi.mock("@tanstack/react-router", () => ({ Link: () => null }));
const { PreviewCard } = await import("./CsvPreviewCard.tsx");

const file = { encoding: "UTF-8", delimiter: "Semikolon", header: [], fields: [], mapping: {}, vehicle: null, problem: null };
const render = (preview: Preview, meta: Parameters<typeof PreviewCard>[0]["meta"]) =>
  renderToStaticMarkup(createElement(PreviewCard, { preview, busy: false, vehicleId: null, meta, onImport: () => {}, choices: new Map(), onChoose: () => {} }));

it("zeigt jenseits der 200 Zeilen jeden Kontakt, der sich trotzdem anlegen lässt (#4167)", () => {
  const rows = Array.from({ length: 451 }, (_, i): Preview["rows"][number] => {
    const line = i + 2;
    return { line, lines: [line], title: `Firma ${line}`, status: "dublette", message: "Gibt es schon", canCreate: i >= 250 };
  });
  const html = render(
    { kind: "kontakte", source: "csv", ...file, counts: { neu: 0, dublette: 451, fehler: 0 }, rows },
    { list: "/kontakte", back: "", singular: "Kontakt", plural: "Kontakte" },
  );
  expect(html.match(/Trotzdem anlegen/g)).toHaveLength(201);
  expect(html.match(/<tr>/g)).toHaveLength(1 + 201 + 200);
});

it("zeigt neben hunderten Dubletten auch die neuen Fahrten und nennt Zeilen ohne Eintrag (#4635)", () => {
  const rows = Array.from({ length: 401 }, (_, i): Preview["rows"][number] => {
    const line = i + 2;
    const status = i < 250 ? "dublette" : i < 251 ? "uebersprungen" : "neu";
    return { line, lines: [line], title: `Fahrt ${line}`, status, message: null, canCreate: false };
  });
  const html = render(
    { kind: "fahrten", source: "csv", ...file, counts: { neu: 150, dublette: 250, uebersprungen: 1, fehler: 0 }, rows },
    { list: "/fahrtenbuch", back: "", singular: "Fahrt", plural: "Fahrten" },
  );
  expect(html).toContain("150 neu, 250 Dubletten, 1 ohne Eintrag, 0 mit Fehlern. Übernommen werden die neuen; alle anderen Zeilen überspringt Haben.");
  expect(html.match(/<tr>/g)).toHaveLength(1 + 200 + 1 + 150);
  expect(html).toContain("Ohne Eintrag");
  expect(html).toContain("Weitere 50 Zeilen sind nicht aufgeführt.");
});
