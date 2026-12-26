import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * useKontoAbruf über einen ganzen Durchgang von „Alle abrufen“ (#3863): React läuft echt, `bank` spielt den Server.
 */
type Konto = { iban: string; name: string; ohneAbruf: boolean };
type Conn = { id: string; bankName: string; status: "aktiv" | "tan" | "fehler"; lastSyncAt: string; accounts: Konto[] };
const bank = vi.hoisted(() => ({
  fints: [] as Conn[],
  eb: [] as unknown[],
  psp: [] as unknown[],
  neuLaden: () => {},
  sync: (async () => {}) as unknown as (id: string) => Promise<unknown>,
  ebSync: (async () => ({ added: 0, gaps: [], error: null })) as (id: string) => Promise<unknown>,
  aufrufe: [] as string[],
}));
vi.mock("@tanstack/react-router", () => ({
  Link: () => null,
  getRouteApi: () => ({ useRouteContext: () => "2026-12-23" }),
  useNavigate: () => () => {},
  useRouter: () => ({ invalidate: async () => bank.neuLaden() }),
}));
vi.mock("@tanstack/react-start", () => {
  const kette: unknown = new Proxy(() => kette, { get: () => kette, apply: () => kette });
  return { createServerFn: kette, createMiddleware: kette, useServerFn: (f: unknown) => f };
});
vi.mock("../../server/functions/fints.ts", () => ({
  syncFints: ({ data }: { data: string }) => {
    bank.aufrufe.push(`fints ${data}`);
    return bank.sync(data);
  },
  cancelFints: async () => ({}),
  connectFints: async () => ({}),
  continueFints: async () => ({}),
  disconnectFints: async () => ({ ok: true }),
}));
vi.mock("../../server/functions/bank.ts", () => ({
  syncBankConnection: ({ data }: { data: string }) => {
    bank.aufrufe.push(`eb ${data}`);
    return bank.ebSync(data);
  },
  connectBank: async () => ({}),
  disconnectBank: async () => ({}),
  getEnableBanks: async () => [],
}));
const platzhalter = {
  DATABASE_URL: "postgres://unused@localhost/unused",
  BETTER_AUTH_SECRET: "x".repeat(32),
  BETTER_AUTH_URL: "http://localhost:3000",
  HABEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
};
for (const [name, wert] of Object.entries(platzhalter)) process.env[name] ??= wert;
const { useFintsZustand } = await import("../../components/FintsAbruf.tsx");
const { KontoHinweis, useKontoAbruf } = await import("./-bank-abruf.tsx");

const document = { activeElement: null, addEventListener: () => {}, removeEventListener: () => {} };
vi.stubGlobal("document", document);
vi.stubGlobal("window", { event: undefined, document, addEventListener: () => {}, removeEventListener: () => {} });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const container = () =>
  ({
    nodeType: 1,
    nodeName: "DIV",
    tagName: "DIV",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    addEventListener: () => {},
    removeEventListener: () => {},
    ownerDocument: { addEventListener: () => {}, removeEventListener: () => {} },
  }) as unknown as HTMLElement;

let abruf: ReturnType<typeof useKontoAbruf>;
let zustand: ReturnType<typeof useFintsZustand>;
function Probe({ data }: { data: unknown }) {
  zustand = useFintsZustand();
  abruf = useKontoAbruf(data as never, { fintsZustand: zustand, connecting: false, setConnecting: () => {}, result: null, wahl: null, von: "/bank" });
  return null;
}

const GESTERN = "2026-12-22T06:00:00.000Z";
const NACHTS = "2026-12-23T02:00:00.000Z";
const JETZT = "2026-12-23T08:00:00.000Z";

const verbindung = (id: string, bankName: string, iban: string): Conn => ({
  id,
  bankName,
  status: "aktiv",
  lastSyncAt: GESTERN,
  accounts: [{ iban, name: `${bankName} Girokonto`, ohneAbruf: false }],
});
const daten = () => ({
  sync: { configured: true, callbackUrl: "", connections: [...bank.eb], konflikte: [] },
  fints: { configured: true, connections: bank.fints.map((c) => ({ ...c })) },
  zahlungsdienstleister: { verbindungen: [...bank.psp], anbieter: [] },
});
const setze = (id: string, werte: Partial<Conn>) => {
  bank.fints = bank.fints.map((c) => (c.id === id ? { ...c, ...werte } : c));
};
/** Zustand am Server ändern und die Seite neu laden */
const aendern = async (id: string, werte: Partial<Conn>) => {
  setze(id, werte);
  await act(async () => bank.neuLaden());
};

const tan = (vorgang: string) => ({ art: "tan", vorgang, text: "TAN bitte", entkoppelt: false });
/** Antworten wie abschliessen in fints-abruf.ts */
const geholt = (id: string, einleitung = bank.fints.find((c) => c.id === id)?.bankName) => {
  setze(id, { status: "aktiv", lastSyncAt: JETZT });
  return { art: "fertig", ok: true, meldung: `${einleitung}, 0 neue Umsätze.`, hinweise: [], neu: 0, verbindungId: id };
};
const gescheitert = (id: string, meldung: string, status: Conn["status"]) => {
  setze(id, { status });
  return { art: "fertig", ok: false, meldung, hinweise: [], neu: 0, verbindungId: id };
};
const zeige = () =>
  renderToStaticMarkup(createElement("div", null, abruf.bereich))
    .replace(/<[^>]+>/g, "|")
    .replace(/\|+/g, "|");

type Formular = { onSchritt: (s: unknown) => Promise<void>; onAbbrechen: () => void };
/** Das Formular des offenen Schritts, um wie SchrittForm nach continueFints zu antworten */
function schrittFormular(): Formular {
  const suche = (n: unknown): Formular | null => {
    if (Array.isArray(n)) return n.map(suche).find(Boolean) ?? null;
    if (!n || typeof n !== "object") return null;
    const p = (n as { props?: Record<string, unknown> }).props;
    if (!p) return null;
    if (p.schritt && p.onSchritt) return p as never;
    return suche(p.children);
  };
  const f = suche(abruf.bereich);
  if (!f) throw new Error("Kein Schritt der Bank offen");
  return f;
}
const antworte = (s: () => unknown) => act(async () => schrittFormular().onSchritt(s()));

/** „Alle abrufen“, das an der TAN der Zweitbank anhält; Banken davor beantwortet vorher */
async function haeltAnZweitbank(vorher: (id: string) => unknown = geholt) {
  bank.sync = async (id) => (id === "z" ? tan("v1") : vorher(id));
  await act(async () => abruf.alleAbrufen());
}
async function mitAltbank() {
  bank.fints = [verbindung("a", "Altbank", "DE75512108001245126199"), ...bank.fints];
  await act(async () => bank.neuLaden());
}

let root: ReturnType<typeof createRoot>;
beforeEach(async () => {
  bank.eb = [];
  bank.psp = [];
  bank.aufrufe = [];
  bank.fints = [verbindung("z", "Zweitbank", "DE39500105175407324924"), verbindung("t", "Testbank", "DE02120300000000202051")];
  bank.neuLaden = () => root.render(createElement(Probe, { data: daten() }));
  root = createRoot(container());
  await act(async () => bank.neuLaden());
});
afterEach(async () => act(async () => root.unmount()));

const testbank = { art: "fints", verbindungId: "t" } as const;
const BEIDE = "|Zweitbank und Testbank noch nicht abgerufen. Hole sie mit „Jetzt abrufen“.|";
const NUR_TESTBANK = "|Testbank noch nicht abgerufen. Hole sie mit „Jetzt abrufen“.|";
const NUR_ZWEITBANK = "|Zweitbank noch nicht abgerufen. Hole sie mit „Jetzt abrufen“.|";

describe("Welche Banken der Hinweis nennt, wenn „Alle abrufen“ anhält (#3863)", () => {
  it("nach der Freigabe die, die der Durchgang nicht mehr gefragt hat", async () => {
    await haeltAnZweitbank();
    expect(bank.aufrufe).toEqual(["fints z"]);
    expect(zeige()).not.toContain("noch nicht abgerufen");
    await antworte(() => geholt("z"));
    expect(zeige()).toContain(`|Zweitbank, 0 neue Umsätze.${NUR_TESTBANK}`);
  });

  it("nach „Abbrechen“ auch die mit der offenen Freigabe, aber keine, die der Durchgang schon geholt hat", async () => {
    await mitAltbank();
    await haeltAnZweitbank();
    expect(bank.aufrufe).toEqual(["fints a", "fints z"]);
    await act(async () => schrittFormular().onAbbrechen());
    expect(zeige()).toContain(BEIDE);
  });

  it("auch eine, bei der danach der tägliche Abruf gescheitert ist: Er setzt den Zeitpunkt trotzdem", async () => {
    await haeltAnZweitbank();
    await act(async () => schrittFormular().onAbbrechen());
    await aendern("t", { lastSyncAt: new Date(Date.now() + 1000).toISOString() });
    expect(zeige()).toContain(BEIDE);
  });

  it("und sagt sie Screenreadern über einen Platz an, der schon vorher da ist, nur einmal", async () => {
    const ansage = () => renderToStaticMarkup(createElement("div", null, abruf.ansage));
    expect(ansage()).toBe('<div><span class="visually-hidden" role="status"></span></div>');
    await haeltAnZweitbank();
    await act(async () => schrittFormular().onAbbrechen());
    expect(ansage()).toBe(`<div><span class="visually-hidden" role="status">${BEIDE.slice(1, -1)}</span></div>`);
    expect(renderToStaticMarkup(createElement("div", null, abruf.bereich))).not.toContain('role="status"');
  });

  it("auch eine, die der tägliche Abruf geholt hat, seit die Seite offen ist", async () => {
    setze("z", { lastSyncAt: NACHTS });
    setze("t", { lastSyncAt: NACHTS });
    await haeltAnZweitbank();
    await antworte(() => geholt("z"));
    expect(zeige()).toContain(NUR_TESTBANK);
  });

  it("auch eine, die im Durchgang nicht erreichbar war: An ihrer Zeile steht dann kein Fehler", async () => {
    await mitAltbank();
    await haeltAnZweitbank((id) => gescheitert(id, "Abruf fehlgeschlagen: Bank nicht erreichbar (503)", "aktiv"));
    await antworte(() => geholt("z"));
    expect(zeige()).toContain("|Altbank und Testbank noch nicht abgerufen.");
  });

  it("keine, die den Zugang abgelehnt hat: An ihrer Zeile steht „Zugang ändern“, und noch ein Versuch kann ihn sperren", async () => {
    await mitAltbank();
    await haeltAnZweitbank((id) => gescheitert(id, "Abruf fehlgeschlagen: PIN ungültig. (9942)", "fehler"));
    await antworte(() => geholt("z"));
    expect(zeige()).toContain(NUR_TESTBANK);
  });

  it("keine ohne Konto zum Abrufen, auch wenn es erst danach stillgelegt wird oder an eine andere Verbindung geht", async () => {
    const [giro] = bank.fints[1]!.accounts;
    const tagesgeld = { iban: "DE12500105170648489890", name: "Testbank Tagesgeld", ohneAbruf: true };
    await aendern("t", { accounts: [tagesgeld, giro!] });
    await haeltAnZweitbank();
    await act(async () => schrittFormular().onAbbrechen());
    expect(zeige()).toContain(BEIDE);
    await aendern("t", { accounts: [tagesgeld, { ...giro!, ohneAbruf: true }] });
    expect(zeige()).toContain(NUR_ZWEITBANK);
    await aendern("t", { accounts: [] });
    expect(zeige()).toContain(NUR_ZWEITBANK);
  });

  it("keine mehr, sobald sie mit „Jetzt abrufen“ geholt ist", async () => {
    await haeltAnZweitbank();
    await act(async () => schrittFormular().onAbbrechen());
    bank.sync = async (id) => geholt(id);
    await act(async () => abruf.abrufen({ art: "fints", verbindungId: "z" }));
    expect(zeige()).toContain(NUR_TESTBANK);
    await act(async () => abruf.abrufen(testbank));
    expect(zeige()).not.toContain("noch nicht abgerufen");
  });

  it("keine mehr, sobald sie mit demselben Zugang neu verbunden ist, wohl aber nach einer falschen PIN dabei", async () => {
    await haeltAnZweitbank();
    await act(async () => schrittFormular().onAbbrechen());
    // „Bank hinzufügen › FinTS“ kennt die bisherige Verbindung nicht; sie behält ihre ID (#1617)
    await act(async () => zustand.neuVerbinden());
    await act(async () => zustand.setOffen({ fuer: "neu", schritt: tan("v2") as never }));
    await antworte(() => ({ art: "fertig", ok: false, meldung: "PIN ungültig. (9942)", hinweise: [], neu: 0 }));
    expect(zeige()).toContain(BEIDE);
    await act(async () => zustand.neuVerbinden());
    await act(async () => zustand.setOffen({ fuer: "neu", schritt: tan("v3") as never }));
    await antworte(() => geholt("t", "Testbank verbunden"));
    expect(zeige()).toBe(`|Testbank verbunden, 0 neue Umsätze.${NUR_ZWEITBANK}`);
  });

  it("niemanden aus dem vorigen Durchgang, wenn der neue nicht anhält", async () => {
    await haeltAnZweitbank();
    await act(async () => schrittFormular().onAbbrechen());
    expect(zeige()).toContain(BEIDE);
    bank.sync = async (id) => gescheitert(id, "Abruf fehlgeschlagen: Bank nicht erreichbar.", "aktiv");
    await act(async () => abruf.alleAbrufen());
    expect(zeige()).toContain("Bank nicht erreichbar.");
    expect(zeige()).not.toContain("noch nicht abgerufen");
  });

  it("niemanden, solange das Formular offen und „Jetzt abrufen“ gesperrt ist; danach steht er wieder da", async () => {
    await haeltAnZweitbank();
    await act(async () => schrittFormular().onAbbrechen());
    await act(async () => abruf.zugangAendern(testbank));
    expect(zeige()).not.toContain("noch nicht abgerufen");
    await act(async () => zustand.setVerbinden(false));
    expect(zeige()).toContain(BEIDE);
  });
});

describe("Meldungen von „Alle abrufen“ (#4046)", () => {
  const LAEUFT = "Diese Verbindung wird gerade abgerufen. Versuche es gleich noch einmal.";

  it("FinTS: Jede Bank behält ihre Meldung, ein Fehler nennt die Bank; der nächste Abruf beginnt mit einer leeren Liste", async () => {
    bank.sync = async (id) => {
      if (id === "z") throw new Error(LAEUFT);
      return geholt(id);
    };
    await act(async () => abruf.alleAbrufen());
    expect(zeige()).toBe(`|Zweitbank: ${LAEUFT}|Testbank, 0 neue Umsätze.|`);
    await act(async () => abruf.abrufen(testbank));
    expect(zeige()).toBe("|Testbank, 0 neue Umsätze.|");
    await act(async () => abruf.alleAbrufen());
    expect(zeige()).toBe(`|Zweitbank: ${LAEUFT}|Testbank, 0 neue Umsätze.|`);
  });

  it("FinTS: Auch nach der Freigabe einer Bank stehen die Meldungen der Banken davor noch da, Hinweise mit ihrer Bank", async () => {
    await mitAltbank();
    await haeltAnZweitbank((id) => ({ ...geholt(id), hinweise: ["Lücke zum vorigen Import"] }));
    await antworte(() => gescheitert("z", "Abruf fehlgeschlagen: TAN ungültig. (9941)", "fehler"));
    expect(zeige()).toContain("|Altbank, 0 neue Umsätze.|Altbank: Lücke zum vorigen Import|Zweitbank: Abruf fehlgeschlagen: TAN ungültig. (9941)|");
  });

  it("FinTS: Bei zwei Zugängen zur selben Bank nennt ein Fehler auch das Konto", async () => {
    await aendern("t", { bankName: "Zweitbank" });
    bank.sync = async (id) => (id === "z" ? gescheitert(id, "Abruf fehlgeschlagen: Bank nicht erreichbar (503)", "aktiv") : geholt(id));
    await act(async () => abruf.alleAbrufen());
    expect(zeige()).toBe("|Zweitbank …4924: Abruf fehlgeschlagen: Bank nicht erreichbar (503)|Zweitbank, 0 neue Umsätze.|");
  });

  it("Enable Banking: Jede Bank behält ihre Meldung, ein Fehler nennt die Bank; der nächste Abruf beginnt mit einer leeren Liste", async () => {
    const ebBank = (id: string, aspspName: string) => ({ id, aspspName, psuType: "business", status: "aktiv", accounts: [] });
    bank.eb = [ebBank("n", "Nordbank"), ebBank("s", "Südbank"), ebBank("w", "Westbank")];
    bank.fints = [];
    await act(async () => bank.neuLaden());
    bank.ebSync = async (id) => {
      if (id === "n") throw new Error(LAEUFT);
      return id === "s" ? { added: 0, gaps: ["Lücke zum vorigen Import"], error: "Bank nicht erreichbar" } : { added: 2, gaps: [], error: null };
    };
    const alle = `|Nordbank: ${LAEUFT}|Südbank: Bank nicht erreichbar|Südbank: Lücke zum vorigen Import|Westbank: 2 neue Umsätze.|`;
    await act(async () => abruf.alleAbrufen());
    expect(zeige()).toBe(alle);
    await act(async () => abruf.abrufen({ art: "enablebanking", verbindungId: "w" }));
    expect(zeige()).toBe("|Westbank: 2 neue Umsätze.|");
    await act(async () => abruf.alleAbrufen());
    expect(zeige()).toBe(alle);
  });
});

describe("Sperren rund um „Alle abrufen“ (#3863)", () => {
  it("FinTS wartet schon während Enable Banking und ist danach wieder frei, auch nach einem Fehler", async () => {
    bank.eb = [{ id: "e", aspspName: "Nordbank", psuType: "business", status: "aktiv", accounts: [] }];
    await act(async () => bank.neuLaden());
    const nordbank = { abbrechen: (_grund: Error) => {} };
    bank.ebSync = () =>
      new Promise((_, ablehnen) => {
        nordbank.abbrechen = ablehnen;
      });
    bank.sync = async (id) => {
      if (id === "z") throw new Error("Netz weg");
      return geholt(id);
    };
    const lauf: Promise<void>[] = [];
    await act(async () => {
      lauf.push(abruf.alleAbrufen());
    });
    expect(bank.aufrufe).toEqual(["eb e"]);
    expect(abruf.abrufbar(testbank)).toEqual({
      geht: false,
      grund: expect.objectContaining({ text: "„Trennen“, „Zugang ändern“ und „Jetzt abrufen“ gehen wieder, sobald „Alle abrufen“ fertig ist." }),
    });
    expect(abruf.zugangGesperrt(testbank)).toBe(true);
    expect(abruf.alleGesperrt).toBe(true);
    await act(async () => {
      nordbank.abbrechen(new Error("Netz weg"));
      await lauf[0];
    });
    expect(bank.aufrufe).toEqual(["eb e", "fints z", "fints t"]);
    expect(abruf.abrufbar(testbank)).toEqual({ geht: true, grund: null });
    expect(abruf.zugangGesperrt(testbank)).toBe(false);
    expect(abruf.alleGesperrt).toBe(false);
  });

  it("„Alle abrufen“ wartet auf das offene Formular und nennt den Grund", async () => {
    expect(abruf.alleGesperrt).toBe(false);
    await act(async () => abruf.zugangAendern(testbank));
    expect(abruf.alleGesperrt).toBe(true);
    expect(abruf.alleGrund?.text).toBe("„Alle abrufen“ geht wieder, sobald das Verbinden über FinTS fertig oder abgebrochen ist.");
  });

  it("der gesperrte Knopf im Hinweis zum Konto zeigt auf den Grund im Seitenkopf", async () => {
    const status = { text: "Fehlgeschlagen", tone: "danger", emphasis: "urgent", detail: null };
    const karte = { id: "k", name: "Testbank Girokonto", status, zugang: testbank, fehler: null } as never;
    const html = () =>
      renderToStaticMarkup(
        createElement(KontoHinweis, {
          karte,
          alle: null,
          data: daten() as never,
          abruf,
          dateiFuer: () => {},
          vonHand: { konten: new Set<string>(), eintragen: () => {} },
          zuVerbindungen: () => {},
        }),
      );
    expect(html()).not.toContain("disabled");
    await act(async () => zustand.setAlleLaeuft(true));
    const id = abruf.abrufbar(testbank).grund?.id;
    expect(id).toBeTruthy();
    expect(html()).toMatch(/<button[^>]*disabled=""/);
    expect(html()).toContain(`aria-describedby="${id}"`);
  });
});
