import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { BESTAETIGEN_HOECHSTENS, ersteMarkierbare, fokusNachBuchen, type Gebucht, markierenText, umschalten } from "../lib/bestaetigen-grenze.ts";
import { useAction } from "../lib/use-action.ts";
import { confirmProposalsFn } from "../server/functions/bank-bestaetigen.ts";
import { BANK_BESTAETIGEN_GRUPPE, BANK_MARKIEREN_GRUPPE } from "../lib/tastenkuerzel.ts";
import { useTastenkuerzel } from "../lib/use-tastenkuerzel.ts";
import { mitVoranmeldungFrage } from "../lib/voranmeldung-rueckfrage.ts";
import { restOffen, TransactionStatus } from "./BankStatus.tsx";
import { ButtonTip } from "./ButtonTip.tsx";
import { Icon } from "./Icon.tsx";
import { Status } from "./Status.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";

/*
 * Vorschläge der Bankliste bestätigen (#1440, Stufe 2): Umsätze mit einem Vorschlag lassen sich markieren und gemeinsam
 * bestätigen, einer allein auch direkt in seiner Zeile (#1631). Der Server berechnet den Vorschlag neu und bucht alles oder
 * nichts (server/modules/bank/bestaetigen.ts). Haben bucht dabei nie von selbst: Gebucht wird erst mit dem Klick oder Enter.
 */

export type MitVorschlag = { id: string; bestaetigung: { text: string } | null };

/** Markierung der Umsätze mit Vorschlag; Umsätze, die nicht mehr in der Liste stehen, fallen heraus */
export function useBestaetigen(umsaetze: readonly MitVorschlag[]) {
  const router = useRouter();
  const confirmFn = mitVoranmeldungFrage(useServerFn(confirmProposalsFn));
  const action = useAction();
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  const markierbar = umsaetze.filter((u) => u.bestaetigung).map((u) => u.id);
  const markierbarKey = markierbar.join(",");
  const gebucht = useRef<(Gebucht & { rollen: boolean }) | null>(null);

  // Nach dem Buchen oder bei anderem Filter zeigt die Liste andere Umsätze: nichts Unsichtbares bleibt markiert
  // biome-ignore lint/correctness/useExhaustiveDependencies: markierbarKey steht für die Liste der markierbaren Umsätze
  useEffect(() => {
    setMarked((prev) => {
      const behalten = markierbar.filter((id) => prev.has(id));
      return behalten.length === prev.size ? prev : new Set(behalten);
    });
  }, [markierbarKey]);

  // Nach dem Bestätigen einer Zeile (#1631), sobald neue Liste und Meldung da sind, in welcher Reihenfolge auch immer
  // biome-ignore lint/correctness/useExhaustiveDependencies: markierbarKey steht für die Liste der markierbaren Umsätze
  useEffect(() => {
    const { current } = gebucht;
    if (!current || !action.notice) return;
    const aktiv = document.activeElement;
    const ziel = fokusNachBuchen(current, markierbar, !aktiv || aktiv === document.body ? "body" : aktiv.id);
    if (ziel === "warten") return;
    gebucht.current = null;
    if (ziel === "meldung") action.setNotice({ tone: action.notice.tone, text: action.notice.text, fokus: true, ...(!current.rollen && { ruhig: true }) });
    else if (ziel) document.getElementById(`tx-${ziel}`)?.focus({ preventScroll: !current.rollen });
  }, [markierbarKey, action.notice]);

  const toggle = (id: string) => {
    const { markiert, voll } = umschalten(marked, id);
    setMarked(markiert);
    if (voll) action.setNotice({ tone: "info", text: `Höchstens ${BESTAETIGEN_HOECHSTENS} Umsätze lassen sich auf einmal bestätigen.` });
  };

  const confirm = (ids: readonly string[], zeile?: Gebucht & { rollen: boolean }) =>
    action.run(async () => {
      const { count } = await confirmFn({ data: { transactionIds: [...ids] } });
      setMarked((prev) => new Set([...prev].filter((id) => !ids.includes(id))));
      gebucht.current = zeile ?? null;
      await router.invalidate();
      const text = count === 1 ? "Ein Umsatz bestätigt und gebucht." : `${count} Umsätze bestätigt und gebucht.`;
      action.setNotice({ tone: "ok", text, ...(zeile && { ruhig: true }) });
    });

  /**
   * Ein Umsatz direkt aus seiner Zeile (#1631). Knopf und Vorschlag verschwinden mit dem Buchen, der Fokus geht deshalb weiter
   * (`fokusNachBuchen`). `rollen` nur mit der Tastatur; ein Klick lässt die Liste stehen.
   */
  const bestaetige = (id: string, { rollen }: { rollen: boolean }) => {
    // Schon gebucht, nur die Liste ist noch die alte
    if (gebucht.current?.id === id) return;
    return confirm([id], { id, vorher: markierbar, rollen });
  };

  return {
    markierbar,
    marked,
    toggle,
    /** Höchstens so viele, wie der Server auf einmal bucht: sonst scheitert der Klick erst beim Bestätigen */
    setAlle: (an: boolean) => setMarked(new Set(an ? ersteMarkierbare(markierbar) : [])),
    confirm,
    bestaetige,
    busy: action.busy,
    notice: action.notice,
  };
}

type Bestaetigen = ReturnType<typeof useBestaetigen>;

/**
 * Kopf der Liste: vorn „alle markieren“, dahinter die Spalten. Ist etwas markiert, stehen statt der Spalten die Zahl und
 * „bestätigen“ da, in derselben Höhe, damit die Liste nicht springt.
 */
export function ListenKopf({ b, children }: { b: Bestaetigen; children: ReactNode }) {
  const grenze = Math.min(b.markierbar.length, BESTAETIGEN_HOECHSTENS);
  const n = b.marked.size;
  return (
    <>
      <div className="tx-kopf tx-wrap">
        {grenze > 0 && (
          <span className="tx-check">
            <input
              type="checkbox"
              className="row-check"
              aria-label={markierenText(b.markierbar.length)}
              checked={n === grenze}
              ref={(el) => {
                if (el) el.indeterminate = n > 0 && n < grenze;
              }}
              onChange={(e) => b.setAlle(e.target.checked)}
              disabled={b.busy}
            />
          </span>
        )}
        {n === 0 ? (
          children
        ) : (
          <div className="tx-confirm-bar">
            <span className="small">{n === 1 ? "1 Vorschlag markiert" : `${n} Vorschläge markiert`}</span>
            <button type="button" className="btn btn-primary btn-sm" disabled={b.busy} onClick={() => void b.confirm([...b.marked])}>
              {`${n} bestätigen`}
            </button>
          </div>
        )}
      </div>
      <NoticeBanner notice={b.notice} />
    </>
  );
}

type StatusUmsatz = Parameters<typeof TransactionStatus>[0]["tx"] & {
  amount: number;
  bestaetigung: { text: string; kosten?: string } | null;
  automatisch: boolean;
  /** Ziel eines Vorschlags ohne Beleg; bei einer eigenen Buchungsregel steht es unter „Regel“ (#4497) */
  buchungsart?: string | null;
  regel?: { id: string; beschreibung: string } | null;
};

/** „KOST2 P1“ bricht in der schmalen Spalte nicht zwischen Feld und Kennung um */
const ohneUmbruch = (kosten = "") => kosten.replace(/(KOST[12]) /g, "$1\u00a0");

/** Status einer Zeile: Ein Vorschlag nennt gleich, was gebucht wird („Rechnung 2026-003“), und am aufgeteilten Umsatz den Rest */
export function UmsatzStatus({ tx }: { tx: StatusUmsatz }) {
  if (!tx.bestaetigung) {
    // Eine eigene Buchungsregel, die sich nicht ohne Weiteres bestätigen lässt: „Regel“ mit dem Ziel darunter (#4497)
    if (tx.regel)
      return (
        <Status tone="info" emphasis="notice" detail={tx.buchungsart}>
          Regel
        </Status>
      );
    return (
      <>
        <TransactionStatus tx={tx} />
        {tx.automatisch && (
          <span className="small muted" style={{ display: "block" }}>
            automatisch zugeordnet
          </span>
        )}
      </>
    );
  }
  const detail = [ohneUmbruch(tx.bestaetigung.kosten), tx.open !== tx.amount && restOffen(tx.open)].filter(Boolean).join(" · ");
  return (
    <Status tone="info" emphasis="notice" detail={detail}>
      <span className="visually-hidden">{tx.regel ? "Regel: " : "Vorschlag: "}</span>
      {tx.regel ? (
        <>
          <span className="regel-ziel">{tx.bestaetigung.text}</span>{" "}
          <span className="badge" aria-hidden="true">
            Regel
          </span>
        </>
      ) : (
        tx.bestaetigung.text
      )}
    </Status>
  );
}

/** Markierfeld einer Zeile; Umsätze ohne Vorschlag lassen sich nicht markieren */
export function ZeilenMarkierung({ id, b, label }: { id: string; b: Bestaetigen; label: string }) {
  if (!b.markierbar.includes(id)) return null;
  return (
    <span className="tx-check">
      <input
        type="checkbox"
        className="row-check"
        aria-label={`${label} markieren`}
        checked={b.marked.has(id)}
        onChange={() => b.toggle(id)}
        disabled={b.busy}
      />
    </span>
  );
}

/** Knopf am Ende einer Zeile: bestätigt ihren Vorschlag, dieselbe Buchung wie über die Markierung (#1631) */
export function ZeileBestaetigen({ id, b, label, text }: { id: string; b: Bestaetigen; label: string; text: string }) {
  if (!b.markierbar.includes(id)) return null;
  return (
    <span className="tx-bestaetigen">
      <button
        type="button"
        className="btn btn-icon btn-sm"
        aria-label={`Bestätigen: ${label}, ${text}`}
        // Nicht `disabled`: Der Knopf verlöre den Fokus, und das nächste Enter träfe „Zuordnen“ im Panel (`useEnterOrdnetZu`)
        aria-disabled={b.busy || undefined}
        // `detail` zählt die Klicks an einer Stelle: 0 mit der Tastatur, dann rollt die Liste mit; 2 beim Doppelklick, der sonst
        // den Haken mitnähme, der gerade unter den Zeiger gerückt ist
        onClick={(e) => {
          if (!b.busy && e.detail < 2) void b.bestaetige(id, { rollen: e.detail === 0 });
        }}
      >
        <Icon name="check" size={16} />
        <ButtonTip>Bestätigen</ButtonTip>
      </button>
    </span>
  );
}

/**
 * Enter bestätigt den Vorschlag des gewählten Umsatzes, wenn seine Zeile den Fokus hat (#1631). Auf jeder anderen Zeile bleibt
 * Enter der Link und wählt sie: Gebucht wird nur, was im Panel schon zu sehen war, und nie mit gehaltener Taste.
 */
export function useEnterBestaetigt(b: Bestaetigen, gewaehlt: string | undefined) {
  useTastenkuerzel(
    BANK_BESTAETIGEN_GRUPPE,
    {
      bestaetigen: (event) => {
        if (!gewaehlt || (event.target as HTMLElement).id !== `tx-${gewaehlt}`) return false;
        if (!event.repeat && !b.busy) void b.bestaetige(gewaehlt, { rollen: true });
      },
    },
    { aktiv: !!gewaehlt && b.markierbar.includes(gewaehlt) },
  );
}

/** Leertaste markiert den Umsatz mit Fokus zum gemeinsamen Bestätigen */
export function useLeertasteMarkiert(b: Bestaetigen) {
  const { markierbar, toggle } = b;
  useTastenkuerzel(
    BANK_MARKIEREN_GRUPPE,
    {
      markieren: (event) => {
        const target = event.target as HTMLElement;
        const id = target.id?.startsWith("tx-") ? target.id.slice(3) : "";
        if (!markierbar.includes(id)) return false;
        toggle(id);
      },
    },
    { aktiv: markierbar.length > 0 },
  );
}
