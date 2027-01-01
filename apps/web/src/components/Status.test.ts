import { formatEuro } from "@haben/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DocumentStatus } from "./DocumentStatus.tsx";
import { invoiceStatusDetail } from "./InvoiceStatus.tsx";
import { quoteStatusDetail } from "./QuoteStatus.tsx";
import { OutcomeStatus, Status, Badge } from "./Status.tsx";

const html = (element: ReturnType<typeof createElement>) => renderToStaticMarkup(element);
/** Element mit Text als Kind; createElement verlangt children sonst in den Props */
// biome-ignore lint/suspicious/noExplicitAny: Testhelfer für drei Komponenten mit verschiedenen Props
const el = (component: (props: any) => ReturnType<typeof createElement>, props: object, text: string) => createElement(component, props, text);
/** Was Screenreader und Kopieren sehen: Text ohne Tags */
const text = (markup: string) => markup.replace(/<[^>]+>/g, "");

describe("Status", () => {
  it("ruhig: Klasse des Tons, ohne Stufe", () => {
    const markup = html(el(Status, { tone: "ok" }, "Bezahlt"));
    expect(markup).toBe('<span class="status status-ok"><span class="status-label"><span class="status-text">Bezahlt</span></span></span>');
  });

  it("Stufe, Entwurf und Zeile kommen als Klassen dazu", () => {
    const markup = html(el(Status, { tone: "warn", emphasis: "urgent", draft: true, inline: true }, "Überfällig"));
    expect(markup).toContain('class="status status-warn status-urgent status-draft status-inline"');
  });

  it("pulse: der Punkt pulsiert, etwa bei „Wird ausgelesen“ (#1735)", () => {
    expect(html(el(Status, { tone: "info", pulse: true }, "Wird ausgelesen"))).toContain('class="status status-info status-pulse"');
  });

  it("ohne Ton neutral", () => {
    expect(html(el(Status, {}, "Offen"))).toContain('class="status status-neutral"');
  });

  it("Auskunft mit Leerzeichen zum Wort, sonst läse der Screenreader „Bezahltam 30.10.“", () => {
    const markup = html(el(Status, { tone: "ok", detail: "am 30.10." }, "Bezahlt"));
    expect(markup).toContain('<span class="status-detail">am 30.10.</span>');
    expect(text(markup)).toBe("Bezahlt am 30.10.");
  });

  it("leere Auskunft erzeugt keine Zeile", () => {
    expect(html(el(Status, { detail: "" }, "Offen"))).not.toContain("status-detail");
    expect(html(el(Status, { detail: null }, "Offen"))).not.toContain("status-detail");
  });

  it("Ergebnis im Protokoll: Erfolg ruhig, Fehler dringend", () => {
    expect(html(el(OutcomeStatus, { ok: true }, "OK"))).toContain('class="status status-ok status-inline"');
    expect(html(el(OutcomeStatus, { ok: false }, "Fehler 610301200"))).toContain('class="status status-danger status-urgent status-inline"');
  });

  it("Merkmal ohne Punkt und Ton", () => {
    expect(html(el(Badge, {}, "Lieferant"))).toBe('<span class="badge">Lieferant</span>');
  });
});

describe("Beleg wartet auf den Umrechnungskurs", () => {
  it("blau mit „Wartend“, Monat als MM/JJ in Auskunft und Hinweis", () => {
    const markup = html(createElement(DocumentStatus, { status: "wartend", extractionStatus: "keine", kursMonat: "2026-03" }));
    expect(markup).toContain('class="status status-info"');
    expect(markup).toContain('<span class="status-tip">Wird gebucht, sobald der Fremdwährungsumrechnungskurs für 03/26 bekannt ist.</span>');
    expect(text(markup)).toBe("Wartend Kurs 03/26 Wird gebucht, sobald der Fremdwährungsumrechnungskurs für 03/26 bekannt ist.");
  });
});

describe("Auskunft unter dem Status", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-11T10:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  const invoice = { dueDate: "2026-11-23", gross: 476_000, paid: 0, open: 476_000 };

  it("Rechnung: Fälligkeit, Zahlstand, Tage überfällig, Zahldatum, Storno", () => {
    expect(invoiceStatusDetail({ ...invoice, listStatus: "entwurf" })).toBeNull();
    expect(invoiceStatusDetail({ ...invoice, listStatus: "offen" })).toBe("fällig 23.11.");
    expect(invoiceStatusDetail({ ...invoice, listStatus: "teilbezahlt", paid: 238_000, open: 238_000 })).toBe(
      `${formatEuro(238_000)} von ${formatEuro(476_000)}`,
    );
    expect(invoiceStatusDetail({ ...invoice, listStatus: "ueberfaellig", dueDate: "2026-10-02" })).toBe("seit 40 Tagen");
    // Teilweise bezahlt und überfällig: der Rest gehört dazu
    expect(invoiceStatusDetail({ ...invoice, listStatus: "ueberfaellig", dueDate: "2026-11-10", paid: 100_000, open: 376_000 })).toBe(
      `seit 1 Tag, ${formatEuro(376_000)} offen`,
    );
    // Ratenzahlung (#4065): die nächste Rate, überfällig nur, was an Raten fehlt
    const raten = (...open: number[]) => ({
      stand: ["2026-10-02", "2026-11-10", "2026-12-06"].map((dueDate, i) => ({ nr: i + 1, amount: 100_000, open: open[i]!, dueDate, vereinbart: dueDate })),
    });
    expect(invoiceStatusDetail({ ...invoice, listStatus: "teilbezahlt", raten: raten(0, 0, 100_000) })).toBe("Rate 3 von 3 fällig 06.12.");
    expect(invoiceStatusDetail({ ...invoice, listStatus: "ueberfaellig", raten: raten(0, 40_000, 100_000) })).toBe(
      `seit 1 Tag, ${formatEuro(40_000)} · Rate 2 von 3`,
    );
    expect(invoiceStatusDetail({ ...invoice, listStatus: "ueberfaellig", raten: raten(100_000, 100_000, 100_000) })).toBe(
      `seit 40 Tagen, ${formatEuro(200_000)} · 2 von 3 Raten`,
    );
    expect(invoiceStatusDetail({ ...invoice, listStatus: "bezahlt", settledOn: "2026-10-30", raten: raten(0, 0, 0) })).toBe("am 30.10.");
    expect(invoiceStatusDetail({ ...invoice, listStatus: "bezahlt", settledOn: "2026-10-30" })).toBe("am 30.10.");
    expect(invoiceStatusDetail({ ...invoice, listStatus: "bezahlt", settledOn: null })).toBeNull();
    expect(invoiceStatusDetail({ ...invoice, listStatus: "storniert", cancelledBy: "2026-011" })).toBe("durch 2026-011");
    expect(invoiceStatusDetail({ ...invoice, listStatus: "storno", correctsNumber: "2026-010" })).toBe("zu 2026-010");
    expect(invoiceStatusDetail({ ...invoice, listStatus: "korrektur", correctsNumber: null })).toBeNull();
    expect(invoiceStatusDetail({ ...invoice, listStatus: "aufgehoben", aufgehobenDurch: "SHOP-G-0078" })).toBe("durch SHOP-G-0078");
  });

  it("Angebot: Restlaufzeit statt des Datums, das in der Spalte daneben steht", () => {
    expect(quoteStatusDetail({ listStatus: "entwurf", validUntil: "2026-12-06" })).toBeNull();
    expect(quoteStatusDetail({ listStatus: "offen", validUntil: "2026-12-06" })).toBe("gilt noch 25 Tage");
    expect(quoteStatusDetail({ listStatus: "offen", validUntil: "2026-11-12" })).toBe("gilt noch 1 Tag");
    expect(quoteStatusDetail({ listStatus: "offen", validUntil: "2026-11-11" })).toBe("gilt bis heute");
    expect(quoteStatusDetail({ listStatus: "abgelaufen", validUntil: "2026-10-31" })).toBe("seit 11 Tagen");
    expect(quoteStatusDetail({ listStatus: "abgerechnet", validUntil: "2026-10-31", invoiceNumber: "2026-012" })).toBe("mit 2026-012");
    expect(quoteStatusDetail({ listStatus: "abgerechnet", validUntil: "2026-10-31", invoiceNumber: null })).toBeNull();
  });
});
