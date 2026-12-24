import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { leererDauerbeleg } from "../lib/dauerbeleg-werte.ts";

const state = vi.hoisted(() => ({
  hook: null as Record<string, unknown> | null,
  ergebnis: null as Record<string, unknown> | null,
  dialog: null as Record<string, unknown> | null,
}));

// Die Kontaktauswahl zieht die Server Functions und damit die Umgebungsprüfung nach; hier wird nichts davon gebraucht
vi.mock("../server/functions/contacts.ts", () => ({ getContactDetail: vi.fn(), saveContact: vi.fn() }));
vi.mock("../server/functions/bankverbindungen.ts", () => ({ getBankverbindungAuswahl: vi.fn() }));
vi.mock("../server/functions/markenprofile.ts", () => ({ getMarkenprofilAuswahl: vi.fn() }));
vi.mock("../server/functions/company.ts", () => ({ getKontaktVorgaben: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ invalidate: async () => {} }),
  Link: ({ children }: { children?: unknown }) => createElement("span", null, children as never),
}));
// Geprüft wird die Verdrahtung im Formular: sichtcheck hinein in den Hook, rueckfrage hinaus in den Dialog
vi.mock("./use-sichtcheck-speichern.ts", () => ({
  useSichtcheckSpeichern: (props: Record<string, unknown>) => {
    state.hook = props;
    return state.ergebnis;
  },
}));
vi.mock("./ConfirmDialog.tsx", () => ({
  ConfirmDialog: (props: Record<string, unknown>) => {
    state.dialog = props;
    return createElement("div", { "data-dialog": String(props.title) }, props.children as never);
  },
}));

import { DauerbelegForm } from "./DauerbelegForm.tsx";
import type { SichtcheckTreffer } from "./use-sichtcheck-speichern.ts";

/*
 * Verdrahtung des Sichtchecks am gerenderten Formular (#3386): Der Hook bekommt `sichtcheck` samt Speichern, und eine
 * offene Rückfrage aus dem Hook steht als Dialog mit den beiden Wegen „Trotzdem speichern“ und „Abbrechen“ im Formular.
 */
describe("DauerbelegForm: Sichtcheck verdrahtet (#3386)", () => {
  const treffer: SichtcheckTreffer[] = [{ id: "beleg-1", name: "Nordlicht Energie" }];
  const initial = { ...leererDauerbeleg("2026-12-16"), name: "Büromiete Hafenstraße", supplierName: "Hafen Immobilien" };
  const stammdaten = {
    suppliers: [],
    categories: [{ value: "miete", label: "Miete" }],
    kostenstellen: [],
    kleinunternehmer: false,
    rechtsform: "gmbh" as const,
  };

  function rendern(props: {
    sichtcheck: (file: File | null) => Promise<SichtcheckTreffer[]>;
    onSubmit: (values: unknown, file: File | null) => Promise<unknown>;
    erfolg: string;
  }) {
    return renderToStaticMarkup(
      createElement(DauerbelegForm, {
        initial,
        stammdaten,
        vorlage: { isNew: true, datei: { href: "/api/beleg/beleg-1?download", name: "abschlagsplan.pdf", groesse: "2 KB" } },
        busy: false,
        run: async () => true,
        erfolg: props.erfolg,
        onSubmit: props.onSubmit as never,
        sichtcheck: props.sichtcheck,
      }),
    );
  }

  const bestaetigen = vi.fn();
  const abbrechen = vi.fn();
  const speichern = vi.fn();
  const sichtcheck = vi.fn(async () => treffer);
  const onSubmit = vi.fn(async () => {});

  beforeEach(() => {
    state.hook = null;
    state.dialog = null;
    state.ergebnis = { rueckfrage: null, speichern, bestaetigen, abbrechen };
    for (const fn of [bestaetigen, abbrechen, speichern, sichtcheck, onSubmit]) fn.mockClear();
  });

  it("reicht sichtcheck, onSubmit und die Erfolgsmeldung an den Hook und zeigt ohne Rückfrage keinen Dialog", () => {
    const html = rendern({ sichtcheck, onSubmit, erfolg: "Gespeichert. Die Änderung gilt für künftige Belege." });
    expect(state.hook?.sichtcheck).toBe(sichtcheck);
    expect(state.hook?.onSubmit).toBe(onSubmit);
    expect(state.hook?.erfolg).toBe("Gespeichert. Die Änderung gilt für künftige Belege.");
    expect(typeof state.hook?.run).toBe("function");
    expect(state.dialog).toBeNull();
    expect(html).not.toContain("Trotzdem speichern");
  });

  it("zeigt die Rückfrage aus dem Hook mit den Treffern und verdrahtet beide Knöpfe", () => {
    state.ergebnis = { rueckfrage: { werte: initial, file: null, treffer }, speichern, bestaetigen, abbrechen };
    const html = rendern({ sichtcheck, onSubmit, erfolg: "Gespeichert." });
    expect(html).toContain("Dieser Beleg wird Vorlagegrundlage und danach gesperrt — jetzt sichten/korrigieren?");
    expect(html).toContain("Nordlicht Energie");
    expect(state.dialog?.title).toBe("Dieser Beleg wird Vorlagegrundlage und danach gesperrt — jetzt sichten/korrigieren?");
    expect(state.dialog?.confirmLabel).toBe("Trotzdem speichern");
    const dialog = state.dialog as { onConfirm: () => void; onClose: () => void };
    dialog.onConfirm();
    expect(bestaetigen).toHaveBeenCalledTimes(1);
    dialog.onClose();
    expect(abbrechen).toHaveBeenCalledTimes(1);
  });
});
