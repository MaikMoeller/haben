import { expect, it, vi } from "vitest";
import { invoiceDateHint } from "./-freier-entwurf.tsx";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => ({}), useRouter: () => ({}), Link: () => null }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => () => {} }));
vi.mock("../../../server/functions/delivery-notes.ts", () => ({}));
vi.mock("../../../components/EditContactDialog.tsx", () => ({ EditContactDialog: () => null }));
vi.mock("../../../components/NewContactDialog.tsx", () => ({ NewContactDialog: () => null }));
vi.mock("./-entwurf-rahmen.tsx", () => ({ DraftFrame: () => null }));

const rechnung = (leistungVon: string | null, leistungBis: string | null) => ({
  number: "RE-2026-004",
  service: { belegdatum: "2026-07-03", leistungVon, leistungBis },
});

it("nennt, was auf der Rechnung steht, wenn der Monat der Lieferung nicht passt", () => {
  expect(invoiceDateHint("2026-07-01", rechnung("2026-06-01", "2026-06-30"))).toBe(
    "Das Lieferdatum liegt in einem anderen Monat als die Leistung auf Rechnung RE-2026-004 (01.06.2026 bis 30.06.2026). Prüfe, welches Datum stimmt.",
  );
  expect(invoiceDateHint("2026-08-01", rechnung(null, null))).toBe(
    "Das Lieferdatum liegt in einem anderen Monat als die Leistung auf Rechnung RE-2026-004 (03.07.2026). Prüfe, welches Datum stimmt.",
  );
});

it("schweigt im selben Monat, ohne Rechnung und bei einer Anzahlung", () => {
  expect(invoiceDateHint("2026-06-02", rechnung("2026-06-10", "2026-06-30"))).toBeUndefined();
  expect(invoiceDateHint("2026-08-01", null)).toBeUndefined();
  expect(invoiceDateHint("2026-08-01", { number: "RE-2026-004", service: null })).toBeUndefined();
});
