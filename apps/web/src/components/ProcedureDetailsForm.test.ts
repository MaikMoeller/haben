import { isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProcedureDetailsForm } from "./ProcedureDetailsForm.tsx";

const save = vi.hoisted(() => vi.fn(async (_: { data: Record<string, string> }) => {}));
vi.mock("../server/functions/verfahrensdoku.ts", () => ({ saveProcedureDetailsFn: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => save }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: vi.fn() }) }));
vi.mock("../lib/use-action.ts", () => ({
  useAction: () => ({
    busy: false,
    notice: null,
    run: async (action: () => Promise<unknown>) => {
      await action();
      return false;
    },
  }),
}));

type FormElement = ReactElement<{ onSubmit: (event: object) => Promise<void> }>;

const details = { updatedAt: null, kasse: "Kasse führt Muster" } as Parameters<typeof ProcedureDetailsForm>[0]["details"];

function formular(hatKassenbuch: boolean): FormElement {
  const element = ProcedureDetailsForm({ details, hatKassenbuch });
  if (!isValidElement(element) || element.type !== "form") throw new Error("Formular nicht gefunden");
  return element as FormElement;
}

/** Schickt das Formular ab; wie im Browser liefert `get` für ein Feld, das nicht im Formular steht, null */
async function gespeichert(hatKassenbuch: boolean) {
  const html = renderToStaticMarkup(formular(hatKassenbuch));
  vi.stubGlobal(
    "FormData",
    class {
      get = (name: string) => (html.includes(`name="${name}"`) ? `Text ${name}` : null);
    },
  );
  await formular(hatKassenbuch).props.onSubmit({ preventDefault() {}, currentTarget: {} });
  return save.mock.calls[0]?.[0].data;
}

describe("ProcedureDetailsForm: Feld „Kasse“ (#3378)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    save.mockClear();
  });

  it("zeigt das Feld nur mit Kassenbuch", () => {
    expect(renderToStaticMarkup(formular(true))).toContain('name="kasse"');
    expect(renderToStaticMarkup(formular(false))).not.toContain('name="kasse"');
  });

  // Ein leeres Feld „kasse“ würde eine gespeicherte Angabe löschen, etwa nach einem Instanzwechsel ohne Kassenzeilen
  it("schickt ohne Kassenbuch kein Feld „kasse“, damit die gespeicherte Angabe bleibt", async () => {
    const data = await gespeichert(false);
    expect(data).toMatchObject({ verantwortlich: "Text verantwortlich" });
    expect(data).not.toHaveProperty("kasse");
  });

  it("schickt mit Kassenbuch die Angabe mit", async () => {
    expect(await gespeichert(true)).toMatchObject({ kasse: "Text kasse" });
  });
});
