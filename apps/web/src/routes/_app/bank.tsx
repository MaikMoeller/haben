import { tabTitel } from "../../lib/tab-titel.ts";
import { Link, createFileRoute, redirect, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { z } from "zod/mini";
import { type GebuehrZeilen, UmsatzBetrag, useGebuehrZeilen } from "../../components/BankGebuehr.tsx";
import { formatDate } from "../../lib/format.ts";
import { getBankOverview, getBankTransaction } from "../../server/functions/bank.ts";
import { BANK_WECHSEL_GRUPPE } from "../../lib/tastenkuerzel.ts";
import { useTastenkuerzel } from "../../lib/use-tastenkuerzel.ts";
import {
  ListenKopf,
  useBestaetigen,
  useEnterBestaetigt,
  useLeertasteMarkiert,
  UmsatzStatus,
  ZeileBestaetigen,
  ZeilenMarkierung,
} from "../../components/BankBestaetigen.tsx";
import { BankSortierKopf } from "../../components/BankSortierKopf.tsx";
import { VorgemerkteUmsaetze } from "../../components/BankVorgemerkt.tsx";
import { type Data, nextOpenAfter, sprungZiel, umsatzGrenzeText, zuordnungsOptionen } from "./-bank-daten.ts";
import { Fortschritt, LeereListe, useNaechsterOffener } from "./-bank-fortschritt.tsx";
import { AllocationPanel } from "./-bank-zuordnung.tsx";
import { useFintsZustand } from "../../components/FintsAbruf.tsx";
import type { Kontokarte } from "../../lib/kontenkarten.ts";
import { abrufZugang } from "../../lib/kontenkarten-store.ts";
import { useDateiImport } from "./-bank-konto.tsx";
import { useImportAusAdresse } from "./-bank-datei-konto.tsx";
import { NameUndZweckDialog } from "./-bank-name-zweck.tsx";
import { UmsatzFilter } from "./-bank-filter.tsx";
import { UMSATZ_SUCHE_MAX } from "./-bank-suche.ts";
import { textInAdresse } from "../../lib/text-in-adresse.ts";
import { isoDatum } from "../../lib/listen-zeitraum.ts";
import { AmazonAbrufStatus, useAmazonAbruf } from "../../components/AmazonAbruf.tsx";
import { amazonSpEingerichtetFn } from "../../server/functions/amazon.ts";
import { menueGruppe } from "../../lib/menue-gruppe.ts";
import { neuParam } from "../../lib/use-neu-aus-adresse.ts";
import bankStyles from "../../styles/bank.css?url";
import { KontoHinweis, useKontoAbruf, verbindungsZiel } from "./-bank-abruf.tsx";
import { KontenKacheln, KontoAktionen, kartenAktionen } from "./-bank-kartenleiste.tsx";
import { useVonHand } from "./-bank-von-hand.tsx";

const searchSchema = z.object({
  /** Ein Konto oder „alle“ (#617) */
  konto: z.optional(z.union([z.uuid(), z.literal("alle")])),
  filter: z.optional(z.enum(["offen", "zugeordnet", "alle", "vorschlag"])),
  /** Eine von Hand geschriebene Zahl (`?suche=2026`) gilt als Text */
  suche: z.optional(textInAdresse(z.string())),
  umsatz: z.optional(z.uuid()),
  /** Sortierung der Umsatzliste: Spalte und Richtung (#681) */
  sort: z.optional(z.enum(["datum", "gegenpartei", "betrag", "status"])),
  dir: z.optional(z.enum(["auf", "ab"])),
  /** Zeitraum nach Buchungsdatum (#2330) */
  von: z.optional(isoDatum),
  bis: z.optional(isoDatum),
  /** Nur Zugänge oder nur Abgänge, nur Umsätze mit Duplikatsverdacht (#2589) */
  bewegung: z.optional(z.enum(["zugang", "abgang"])),
  dublette: z.optional(z.literal(true)),
  /** Nur Umsätze, die auf keinem Kontoauszug stehen (#2546) */
  ohneauszug: z.optional(z.literal(true)),
  /** Ergebnis der Rückleitung von der Bank */
  abruf: z.optional(z.enum(["ok", "fehler"])),
  meldung: z.optional(z.string().check(z.maxLength(500))),
  /** Nach der Rückleitung: Zustimmung, deren Konten noch zu wählen sind (#2168) */
  wahl: z.optional(z.uuid()),
  /** „Umsätze importieren“ aus der Schnellsuche: Fokus auf den Import am gewählten Konto */
  neu: neuParam,
  /** „Zahlung von Hand eintragen“ von einer Rechnung oder einem Beleg aus (#1867): Dialog offen und vorbelegt */
  rechnung: z.optional(z.uuid()),
  beleg: z.optional(z.uuid()),
});

export const Route = createFileRoute("/_app/bank")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({
    konto: search.konto,
    filter: search.filter,
    suche: search.suche,
    sort: search.sort,
    dir: search.dir,
    von: search.von,
    bis: search.bis,
    bewegung: search.bewegung,
    dublette: search.dublette,
    ohneauszug: search.ohneauszug,
    rechnung: search.rechnung,
    beleg: search.beleg,
  }),
  // Der gewählte Umsatz steht nicht in loaderDeps: Sein Wechsel lädt nur seine Details (useUmsatzDetails), nicht die Liste.
  // Gelesen wird er hier für das erste Laden und für router.invalidate nach einer Buchung.
  loader: async ({ deps, location }) => {
    const [overview, amazonAbruf] = await Promise.all([
      getBankOverview({
        data: {
          konto: deps.konto,
          filter: deps.filter ?? "offen",
          suche: (deps.suche ?? "").slice(0, UMSATZ_SUCHE_MAX),
          umsatz: (location.search as { umsatz?: string }).umsatz,
          sort: deps.sort ?? "datum",
          dir: deps.dir ?? "ab",
          von: deps.von,
          bis: deps.bis,
          bewegung: deps.bewegung,
          dublette: deps.dublette,
          ohneauszug: deps.ohneauszug,
          rechnung: deps.rechnung,
          beleg: deps.beleg,
        },
      }),
      // „Amazon Datenabruf“ nur mit eingerichtetem Zugang (#1947)
      amazonSpEingerichtetFn(),
    ]);
    if (overview.adresseAlle) throw redirect({ to: "/bank", search: { ...(location.search as z.infer<typeof searchSchema>), konto: "alle" }, replace: true });
    return { ...overview, amazonAbruf };
  },
  head: () => ({ meta: [{ title: tabTitel("Bank") }], links: [{ rel: "stylesheet", href: bankStyles }] }),
  component: BankPage,
});

/** J/K springen zum nächsten bzw. vorigen Umsatz */
function useUmsatzTasten(transactions: Data["transactions"], index: number) {
  const navigate = useNavigate({ from: "/bank" });
  const jump = (step: 1 | -1) => {
    const next = sprungZiel(transactions, index, step, document.activeElement?.id ?? "");
    if (!next) return false;
    void navigate({ search: (prev) => ({ ...prev, umsatz: next }), replace: true });
    document.getElementById(`tx-${next}`)?.focus();
  };
  useTastenkuerzel(BANK_WECHSEL_GRUPPE, { naechster: () => jump(1), voriger: () => jump(-1) });
}

type Details = Awaited<ReturnType<typeof getBankTransaction>>;

/** Aus den Daten der Seite nur, was `getBankTransaction` beim Wechsel des Umsatzes liefert */
const nurDetails = ({ detail, directKinds, ueberzahlungAngeboten, kategorien, ownAccounts }: Details): Details => ({
  detail,
  directKinds,
  ueberzahlungAngeboten,
  kategorien,
  ownAccounts,
});

/**
 * Bis zum nächsten Detail bleibt der angezeigte Umsatz stehen, auch für J/K. Beim Zurückwechseln braucht auch der erste
 * Umsatz frische Details: Sonst belegt das Formular nach einer Buchung seine Felder mit dem alten Vorschlag vor.
 * Lädt der Loader die Liste neu, gelten seine Details, außer das Panel zeigt schon den gewählten Umsatz und sie gehören
 * noch zum vorigen: Dann bleibt er samt Eingaben stehen und lädt noch einmal, denn seine Details können älter sein als
 * die Liste. Steht der gewählte noch aus, gelten sie immer; nach einer Teilbuchung bliebe sonst das alte Formular
 * stehen, nach dem Wechsel von Konto oder Filter ein Umsatz der anderen Liste.
 * `laedt`: Das Panel zeigt noch den vorigen Umsatz oder womöglich veraltete Details; bis zur Antwort darf dort nichts buchen.
 */
function useUmsatzDetails<T extends Data>(geladen: T, umsatz: string | undefined): T & { laedt: boolean } {
  const router = useRouter();
  // Ein Direktlink kann auf einen Umsatz außerhalb der Liste zeigen. Ohne ihn gilt wieder die Vorauswahl der Liste.
  const ziel = umsatz ?? geladen.vorauswahlId;
  const [gezeigt, setGezeigt] = useState({ liste: geladen, details: nurDetails(geladen), veraltet: false });
  if (gezeigt.liste !== geladen) {
    const veraltet = ziel === gezeigt.details.detail?.transaction.id && ziel !== geladen.detail?.transaction.id;
    setGezeigt({ liste: geladen, details: veraltet ? gezeigt.details : nurDetails(geladen), veraltet });
  }
  const zuLaden = gezeigt.veraltet || ziel !== gezeigt.details.detail?.transaction.id ? ziel : undefined;
  const konto = geladen.allAccounts ? "alle" : (geladen.accountId ?? undefined);
  useEffect(() => {
    if (!zuLaden) return;
    // Nur die Antwort zur letzten Wahl gilt, auch wenn eine frühere später ankommt
    const vorbei = new AbortController();
    getBankTransaction({ data: { konto, umsatz: zuLaden } }).then(
      (details) => vorbei.signal.aborted || setGezeigt((bisher) => ({ ...bisher, details, veraltet: false })),
      // Der Loader lädt die ganze Seite und zeigt einen Fehler wie sonst auch
      () => vorbei.signal.aborted || void router.invalidate(),
    );
    return () => vorbei.abort();
  }, [konto, zuLaden, router]);
  return { ...geladen, ...(ziel ? gezeigt.details : { detail: null }), laedt: Boolean(zuLaden) };
}

function BankPage() {
  const search = Route.useSearch();
  const data = useUmsatzDetails(Route.useLoaderData(), search.umsatz);
  const navigate = useNavigate({ from: "/bank" });
  const filter = search.filter ?? "offen";
  const { zeilen, sichtbar, index } = useGebuehrZeilen(data.transactions, data.accounts, data.detail?.transaction.id);
  const karte = data.allAccounts ? null : (data.karten.karten.find((k) => k.id === data.accountId) ?? null);

  // Formulare zum Verbinden (Enable Banking, FinTS) öffnen unter der Leiste im Bereich „Automatischer Abruf“
  const [connecting, setConnecting] = useState(false);
  const fintsZustand = useFintsZustand();
  const abruf = useKontoAbruf(data, {
    fintsZustand,
    connecting,
    setConnecting,
    result: search.abruf ? { ok: search.abruf === "ok", message: search.meldung ?? "" } : null,
    wahl: search.wahl ? { id: search.wahl, hinweis: search.meldung ?? null } : null,
    von: "/bank",
  });
  // Die Meldungen des Amazon-Abrufs stehen bei denen des Dateiimports; schließen schließt sie auch auf dem Server (#2209)
  const datei = useDateiImport(data, () => amazon.meldungenSchliessen());
  const dateiWahl = useImportAusAdresse(data, karte, datei.oeffnenFuer);
  // Ohne Zugang und Amazon-Konto fragt die Seite nicht nach dem Stand (#2042)
  const amazon = useAmazonAbruf(datei.setMessages, Boolean(data.amazonAbruf && data.accounts.some((a) => a.provider === "amazon")));
  const hatAmazonKonto = data.accounts.some((a) => a.provider === "amazon");
  const amazonKonten = new Set(data.accounts.filter((a) => a.provider === "amazon").map((a) => a.id));
  const [nameFuer, setNameFuer] = useState<string | null>(null);
  const nameKonto = data.accounts.find((a) => a.id === nameFuer);
  const { vonHand, eintragenDialog } = useVonHand(data);
  const zuVerbindungen = () => void navigate({ to: "/einstellungen", search: { bereich: "bank" } });
  // „Alle abrufen“ ruft Enable Banking, FinTS und Zahlungsdienstleister ab; die Stores holen ihre Berichte selbst (#2900)
  const hatVerbindungen = data.karten.karten.some((k) => abrufZugang(k.zugang));
  const aktionen = (k: Kontokarte | "alle") =>
    kartenAktionen(k, {
      abruf,
      dateiFuer: datei.oeffnenFuer,
      dateiAlle: dateiWahl.oeffnen,
      nameUndZweck: setNameFuer,
      vonHand,
      zuAuszuegen: (id) => void navigate({ to: "/bank/auszuege", search: { konto: id } }),
      zuVerbindungen,
      zuStore: (verbindungId) => void navigate(verbindungsZiel(verbindungId)),
      hatVerbindungen,
      amazon: data.amazonAbruf && hatAmazonKonto ? { konten: amazonKonten, starten: amazon.start, laeuft: amazon.laeuft } : null,
    });

  const bestaetigen = useBestaetigen(sichtbar);
  useLeertasteMarkiert(bestaetigen);
  // Nur ein Umsatz, den jemand gewählt hat: Nach dem Buchen wählt die Seite sonst den nächsten vor, und Enter buchte ihn gleich mit
  useEnterBestaetigt(bestaetigen, data.laedt || search.umsatz !== data.detail?.transaction.id ? undefined : search.umsatz);
  useUmsatzTasten(sichtbar, index);

  // Derselbe Bereich in beiden Zweigen unten: Mit dem ersten Konto, etwa nach dem Verbinden über FinTS, bleibt er stehen,
  // samt seiner Meldungen
  const bereich = (
    <section key="abruf" className="bank-abruf" aria-label="Automatischer Abruf">
      {abruf.bereich}
      <AmazonAbrufStatus abruf={amazon} mitAbbrechen />
      {datei.meldungen}
    </section>
  );

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">{menueGruppe("/bank")}</div>
          <h1>Bank</h1>
        </div>
        {data.accounts.length > 0 && <KontoAktionen karte={karte} abruf={abruf} punkte={aktionen(karte ?? "alle")} />}
      </div>
      {datei.zielFeld}
      {abruf.ansage}

      {data.accounts.length === 0 ? (
        <>
          {bereich}
          <section className="card">
            <h2>Noch kein Konto</h2>
            <p className="muted" style={{ margin: 0 }}>
              Füge dein Bankkonto unter{" "}
              <Link id="bank-datei-import" to="/einstellungen" search={{ bereich: "bank" }}>
                Einstellungen › Bank
              </Link>{" "}
              hinzu. Wähle dort den automatischen Abruf oder Kontoauszüge als Datei. Dateien importierst du anschließend beim jeweiligen Konto.
            </p>
          </section>
        </>
      ) : (
        <>
          <KontenKacheln data={data} filter={filter} />
          <KontoHinweis
            karte={karte}
            alle={data.allAccounts ? data.karten.karten : null}
            data={data}
            abruf={abruf}
            dateiFuer={datei.oeffnenFuer}
            vonHand={vonHand}
            zuVerbindungen={zuVerbindungen}
          />
          {bereich}

          <UmsatzListe data={data} search={search} zeilen={zeilen} sichtbar={sichtbar} bestaetigen={bestaetigen} />
        </>
      )}

      {nameKonto && (
        <NameUndZweckDialog
          account={nameKonto}
          purposes={data.purposes}
          ledger={data.ledgers[nameKonto.id]}
          sachkonten={data}
          onClose={() => setNameFuer(null)}
        />
      )}
      {eintragenDialog}
      {dateiWahl.dialog}
    </>
  );
}

/** Bis 1100px steht das Panel unter der Liste: Eine Auswahl rollt zu ihm, sobald seine Angaben da sind */
function useZumPanel(selectedId: string | undefined) {
  const panel = useRef<HTMLDivElement>(null);
  const [gewaehlt, setGewaehlt] = useState<string | null>(null);
  useEffect(() => {
    if (!gewaehlt || gewaehlt !== selectedId) return;
    setGewaehlt(null);
    if (!window.matchMedia("(max-width: 1100px)").matches) return;
    const ruhig = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    panel.current?.scrollIntoView({ block: "start", behavior: ruhig ? "instant" : "smooth" });
  }, [gewaehlt, selectedId]);
  return { panel, setGewaehlt };
}

type Zeilen = GebuehrZeilen<Data["transactions"][number]>;

/** Umsätze links, der gewählte mit seiner Zuordnung im Panel rechts */
function UmsatzListe({
  data,
  search,
  zeilen,
  sichtbar,
  bestaetigen,
}: {
  data: Data & { laedt: boolean };
  search: ReturnType<typeof Route.useSearch>;
  zeilen: Zeilen["zeilen"];
  sichtbar: Zeilen["sichtbar"];
  bestaetigen: ReturnType<typeof useBestaetigen>;
}) {
  const { detail } = data;
  const selectedId = detail?.transaction.id;
  const { panel, setGewaehlt } = useZumPanel(selectedId);
  const naechster = useNaechsterOffener(sichtbar, selectedId, setGewaehlt);
  const accountName = new Map(data.accounts.map((a) => [a.id, a.name]));
  return (
    <div className="bank-grid">
      <section className="card tx-karte" aria-label="Umsätze">
        <UmsatzFilter data={data} zeilen={zeilen.length} />
        <Fortschritt data={data} />
        <ListenKopf b={bestaetigen}>
          <BankSortierKopf sort={search.sort ?? "datum"} dir={search.dir ?? "ab"} />
        </ListenKopf>
        <VorgemerkteUmsaetze umsaetze={data.vormerkungen} kontoName={data.allAccounts ? accountName : null} />
        <LeereListe data={data} />
        {zeilen.map(({ umsatz: tx, gebuehr }) => (
          <div key={tx.id} className="tx-wrap">
            {bestaetigen.markierbar.length > 0 && <ZeilenMarkierung id={tx.id} b={bestaetigen} label={tx.counterpartyName || "Umsatz"} />}
            <Link
              id={`tx-${tx.id}`}
              to="/bank"
              search={{ ...search, umsatz: tx.id }}
              replace
              resetScroll={false}
              onClick={() => setGewaehlt(tx.id)}
              className={`table-row tx-cols tx-row${tx.id === selectedId ? " selected" : ""}`}
              aria-current={tx.id === selectedId ? "true" : undefined}
            >
              <span className="muted">{formatDate(tx.bookingDate)}</span>
              <span className="tx-name">{tx.counterpartyName || "–"}</span>
              <span className="tx-zweck muted">
                {[data.allAccounts && accountName.get(tx.bankAccountId), tx.vonHand && "von Hand", tx.purpose].filter(Boolean).join(" · ")}
              </span>
              <UmsatzBetrag betrag={tx.amount} gebuehr={gebuehr?.amount ?? null} />
              <span>
                <UmsatzStatus tx={tx} />
              </span>
            </Link>
            {tx.bestaetigung && <ZeileBestaetigen id={tx.id} b={bestaetigen} label={tx.counterpartyName || "Umsatz"} text={tx.bestaetigung.text} />}
          </div>
        ))}
        {data.grenze && (
          <p className="muted small" style={{ margin: 0, padding: "12px var(--card-pad)" }}>
            {umsatzGrenzeText(data.transactions.length, data.grenze)}
          </p>
        )}
      </section>
      <div ref={panel} className="tx-panel">
        {detail ? (
          <AllocationPanel
            key={`${detail.transaction.id}-${detail.transaction.open}`}
            detail={detail}
            {...zuordnungsOptionen(data)}
            nextOpenId={nextOpenAfter(sichtbar, detail.transaction.id)}
            gebuehr={zeilen.find((z) => z.umsatz.id === selectedId)?.gebuehr ?? null}
            naechster={naechster}
            laedt={data.laedt || bestaetigen.busy}
          />
        ) : (
          <aside className="card" aria-label="Zuordnung">
            <p className="muted tx-leer">Umsatz auswählen.</p>
          </aside>
        )}
      </div>
    </div>
  );
}
