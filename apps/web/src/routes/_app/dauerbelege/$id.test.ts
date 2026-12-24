import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  data: {} as Record<string, unknown>,
  context: { rechtsform: "einzelunternehmen" },
}));

// Die Seite zieht die Server Functions nach; hier wird die Vorbelegung des Formulars aus der gespeicherten Vorlage geprüft
vi.mock("../../../server/functions/dauerbelege.ts", () => ({
  getDauerbelegDetail: vi.fn(),
  getDauerbelegList: vi.fn(),
  getDauerbelegForm: vi.fn(),
  pruefeVorlagegrundlagen: vi.fn(),
  saveDauerbeleg: vi.fn(),
  changeDauerbelegStatus: vi.fn(),
  changeBeendetenDauerbeleg: vi.fn(),
  removeDauerbeleg: vi.fn(),
  runDauerbelegeNow: vi.fn(),
}));
// Das Formular selbst zieht Kontakt- und Bankauswahl nach; gebraucht wird hier nur sein HTML
vi.mock("../../../server/functions/contacts.ts", () => ({ getContactDetail: vi.fn(), saveContact: vi.fn() }));
vi.mock("../../../server/functions/company.ts", () => ({ getKontaktVorgaben: vi.fn() }));
vi.mock("../../../server/functions/bankverbindungen.ts", () => ({ getBankverbindungAuswahl: vi.fn() }));
vi.mock("../../../server/functions/markenprofile.ts", () => ({ getMarkenprofilAuswahl: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({
    options,
    useLoaderData: () => state.data,
    useRouteContext: () => state.context,
  }),
  notFound: () => new Error("notFound"),
  useRouter: () => ({ invalidate: async () => {} }),
  useNavigate: () => async () => {},
  Link: ({ children, to, params, className }: { children: ReactNode; to: string; params?: { id?: string }; className?: string }) =>
    createElement("a", { href: params?.id ? to.replace("$id", params.id) : to, className }, children),
}));

import type { getDauerbelegDetail } from "../../../server/functions/dauerbelege.ts";
import { Route as DetailRoute } from "./$id.tsx";

type Vorlage = Awaited<ReturnType<typeof getDauerbelegDetail>>["vorlage"];

/* Gespeicherter Ankertag einer bestehenden Vorlage (#3390): Das Formular belegt ihn aus anchorDay vor, nicht aus dem
   Tag des nächsten Termins. Sonst würde aus Anker 31 bei Termin 28.02. beim Speichern still der 28. */

const vorlage = (felder: Partial<Vorlage> = {}): Vorlage => ({
  id: "aaaaaaaa-1111-4111-8111-111111111111",
  name: "Testvorlage Miete",
  status: "aktiv",
  supplierName: "Beispielimmobilien",
  supplierUstId: "",
  supplierContactId: null,
  reference: "",
  payment: "bank",
  amounts: [{ taxRate: 1900, net: 100_00, tax: 19_00, category: "miete" }],
  taxShown: true,
  kleinbetrag: false,
  note: "",
  recurrence: "P1M",
  anchorDay: 31,
  startDate: "2027-01-31",
  nextDate: "2027-02-28",
  endDate: null,
  dueDays: 3,
  sha256: null,
  filename: null,
  mimeType: null,
  size: null,
  sevdeskId: null,
  lastRunAt: null,
  lastError: null,
  createdAt: new Date("2027-01-31T10:00:00Z"),
  updatedAt: new Date("2027-02-01T10:00:00Z"),
  ...felder,
});

const detail = (v: Vorlage) => ({
  vorlage: v,
  belege: [],
  termine: [],
  sevdesk: null,
  suppliers: [],
  categories: [],
  kostenstellen: [],
  kleinunternehmer: false,
  today: "2027-02-01",
});

const renderDetail = () => renderToStaticMarkup(createElement((DetailRoute as unknown as { options: { component: ComponentType } }).options.component));

describe("Bestehende Vorlage: gespeicherter Ankertag bleibt in Formular und Vorschau (#3390)", () => {
  beforeEach(() => {
    state.data = detail(vorlage());
  });

  it("belegt das Ankertagfeld mit dem gespeicherten Anker 31, nicht mit dem Tag des Termins 28.02.", () => {
    const html = renderDetail();
    expect(html).toMatch(/name="anchorDay"[^>]*value="31"/);
    expect(html).not.toMatch(/name="anchorDay"[^>]*value="28"/);
  });

  it("zeigt in der Vorschau den 31.03. und 30.04. als Folgetermine", () => {
    const html = renderDetail();
    expect(html).toContain("Danach am 31.03.2027 und 30.04.2027.");
  });

  it("belegt auch einen anderen gespeicherten Anker aus der Vorlage vor", () => {
    state.data = detail(vorlage({ anchorDay: 15, nextDate: "2027-02-15" }));
    const html = renderDetail();
    expect(html).toMatch(/name="anchorDay"[^>]*value="15"/);
    expect(html).toContain("Danach am 15.03.2027 und 15.04.2027.");
  });
});
