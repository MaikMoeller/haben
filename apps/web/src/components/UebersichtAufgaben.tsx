import { formatEuro, unterschreitungText, type Unterschreitung } from "@haben/core";
import { Link } from "@tanstack/react-router";
import { useAction } from "../lib/use-action.ts";
import { daysUntil, formatDate, formatLongDate, relativeDays } from "../lib/format.ts";
import type { SettingsArea } from "../lib/settings-areas.ts";
import type { UmsaetzeMitNeuemPreis } from "../server/modules/bank/index.ts";
import { useBescheidAbhaken } from "../routes/_app/-uebersicht-abhaken.ts";
import { TrimmedList } from "./TrimmedList.tsx";

const todoSuche = (todo: Todo) => (todo.to === "/bank" ? { konto: todo.konto ?? "alle" } : todo.bereich ? { bereich: todo.bereich } : {});

export interface Todo {
  /** Nur bei Einträgen aus Listen nötig; sonst ist der Titel eindeutig */
  id?: string;
  title: string;
  detail: string;
  action: string;
  tone: "info" | "warn" | "neutral";
  to:
    | "/umsatzsteuer/$zeitraum"
    | "/einstellungen"
    | "/einrichtung"
    | "/rechnungen"
    | "/bank"
    | "/anlagen"
    | "/rechnungen/mahnwesen"
    | "/rechnungen/mahnwesen/freigeben"
    | "/finanzamt"
    | "/kontakte/$id"
    | "/auswertungen/liquiditaet"
    | "/fristen"
    | "/belege"
    | "/ueberweisungen"
    | "/rechnungen/$id"
    | "/angebote"
    | "/angebote/$id"
    | "/auftragsbestaetigungen/$id";
  /** Bereich der Einstellungen, wenn to „/einstellungen“ ist */
  bereich?: SettingsArea;
  /** Der Kontakt, wenn to „/kontakte/$id“ ist */
  kontakt?: string;
  /** Der Beleg, wenn to „/rechnungen/$id“, „/angebote/$id“ oder „/auftragsbestaetigungen/$id“ ist; der Link führt zur Karte mit dem Versand */
  beleg?: string;
  /** Das Konto, wenn to „/bank“ ist; ohne Angabe alle, das Standardkonto versteckte sonst offene Umsätze anderer */
  konto?: string;
  /** Pfad einer Seite, den der Server liefert (Link einer Frist, gefilterte Belegliste); geht vor `to` */
  href?: string;
  /** Datum (JJJJ-MM-TT), bis zu dem es zu erledigen ist: Eine Frist in den nächsten zwei Wochen oder schon vorbei geht vor, die frühere zuerst */
  frist?: string;
  /** Bescheid aus dem Postfach, der sich hier direkt als geprüft abhaken lässt (#1819); die ID ist die des Dokuments */
  erledigen?: { id: string };
}

/** Die Liquiditätsvorschau sieht den Kontostand unter dem Mindestbestand (#1381); der Tag zählt wie eine Frist */
export function mindestbestandAufgaben(w: Unterschreitung | null): Todo[] {
  if (!w) return [];
  const { titel, detail } = unterschreitungText(w);
  return [
    {
      title: titel,
      detail,
      frist: w.datum,
      action: "Ansehen",
      tone: "warn",
      to: "/auswertungen/liquiditaet",
    },
  ];
}

/** `grund` tragen nur Voranmeldungen eines Kleinunternehmers, der selbst Steuer schuldet (`Frist`) */
type UebersichtFrist = { titel: string; datum: string; link: string; grund?: string };

/** Warum ein Kleinunternehmer eine Voranmeldung unter „Zu erledigen“ hat; ausführlich steht es an der Frist und auf ihrer Seite */
export const WEGEN_EIGENER_STEUER = ", nötig wegen selbst geschuldeter Umsatzsteuer";

/** Freigaben zum Kontoabruf kommen schon vor ihrem Ablauf mit den überfälligen Fristen (`ueberfaelligeFristen`) */
const laeuftNoch = (frist: UebersichtFrist) => daysUntil(frist.datum) >= 0;

/**
 * Überfällige Fristen wie auf der Seite Fristen (#2103), ohne die Voranmeldung des Zeitraums, die eine eigene Aufgabe hat:
 * eine mit ihrem Titel und direkt zu ihrer Seite, mehrere als ein Eintrag mit Zahl und der ältesten, der zu den Fristen
 * führt (DESIGN.md › Kennzahlen). `weitere`, wenn die Voranmeldung des Zeitraums selbst überfällig ist.
 */
export function fristAufgaben(alle: UebersichtFrist[], weitere: boolean): Todo[] {
  const fristen = alle.filter((f) => !laeuftNoch(f)).sort((a, b) => a.datum.localeCompare(b.datum));
  const aelteste = fristen[0];
  if (!aelteste) return [];
  const gemeinsam = { id: "fristen-ueberfaellig", frist: aelteste.datum, tone: "warn", to: "/fristen" } as const;
  if (fristen.length === 1)
    return [
      {
        ...gemeinsam,
        title: aelteste.titel,
        detail: `Überfällig ${relativeDays(daysUntil(aelteste.datum))} (${formatLongDate(aelteste.datum)})${aelteste.grund ? WEGEN_EIGENER_STEUER : ""}`,
        action: "Öffnen",
        href: aelteste.link,
      },
    ];
  return [
    {
      ...gemeinsam,
      title: `${fristen.length} ${weitere ? "weitere " : ""}Fristen überfällig`,
      detail: `Die älteste seit ${formatLongDate(aelteste.datum)}: ${aelteste.titel}`,
      action: "Ansehen",
    },
  ];
}

interface UnsentMail {
  kind: "rechnung" | "angebot";
  id: string;
  number: string;
  customer: string;
  label: string;
  note: string;
  /** Vielleicht ist die E-Mail doch hinausgegangen */
  unresolved: boolean;
}

/** Geplante E-Mails, die nicht hinausgingen oder bei denen das ungeklärt ist (#4062) */
export function mailAufgaben(mails: UnsentMail[]): Todo[] {
  return mails.map((m) => ({
    id: `mail-${m.id}`,
    title: m.unresolved
      ? `Versand ${m.kind === "angebot" ? "des Angebots" : "der Rechnung"} ${m.number} ungeklärt`
      : `${m.kind === "angebot" ? "Angebot" : "Rechnung"} ${m.number} nicht gesendet`,
    detail: `Geplant für ${m.label} an ${m.customer}: ${m.note}`,
    action: "Öffnen",
    tone: "warn",
    to: m.kind === "angebot" ? "/angebote/$id" : "/rechnungen/$id",
    beleg: m.id,
  }));
}

const UNDELIVERED_TITLE = {
  rechnung: "Rechnung",
  mahnung: "Mahnung zu",
  ratenzahlung: "Ratenzahlung zu",
  angebot: "Angebot",
  auftragsbestaetigung: "Auftragsbestätigung",
};
const UNDELIVERED_TO = { rechnung: "/rechnungen/$id", angebot: "/angebote/$id", auftragsbestaetigung: "/auftragsbestaetigungen/$id" } as const;

/** Mails, die laut Zustellbericht nicht ankamen (#4222) */
export function undeliveredAufgaben(
  mails: (Pick<UnsentMail, "id" | "number"> & {
    kind: keyof typeof UNDELIVERED_TO;
    mail: keyof typeof UNDELIVERED_TITLE;
    recipients: string[];
    reportedAt: Date;
  })[],
): Todo[] {
  return mails.map((m) => ({
    id: `undelivered-${m.mail}-${m.id}`,
    title: `${UNDELIVERED_TITLE[m.mail]} ${m.number} nicht zugestellt`,
    detail: `Nicht erreicht: ${m.recipients.join(", ")}, Zustellbericht vom ${formatDate(m.reportedAt)}`,
    action: "Öffnen",
    tone: "warn",
    to: UNDELIVERED_TO[m.kind],
    beleg: m.id,
  }));
}

/**
 * Offene Angebote vor dem Ablauf (#4052), das früheste zuerst; der letzte Tag zählt wie eine Frist. Eines führt direkt dorthin,
 * wo man nachfasst, mehrere sind wie die überfälligen Fristen ein Eintrag
 */
export function angebotAufgaben(angebote: { id: string; number: string; validUntil: string; customer: string }[]): Todo[] {
  const [erstes] = angebote;
  if (!erstes) return [];
  const gemeinsam = { id: "angebote-ablauf", frist: erstes.validUntil, tone: "info" } as const;
  if (angebote.length === 1)
    return [
      {
        ...gemeinsam,
        title: `Angebot ${erstes.number} läuft ${relativeDays(daysUntil(erstes.validUntil))} ab`,
        detail: `${erstes.customer} · gültig bis ${formatDate(erstes.validUntil)}`,
        action: "Nachfassen",
        to: "/angebote/$id",
        beleg: erstes.id,
      },
    ];
  return [
    {
      ...gemeinsam,
      title: `${angebote.length} Angebote laufen bald ab`,
      detail: `Zuerst ${erstes.number} am ${formatDate(erstes.validUntil)} (${erstes.customer})`,
      action: "Ansehen",
      to: "/angebote",
    },
  ];
}

/** Was in den nächsten 30 Tagen ansteht, das Früheste zuerst: Eins führt zu seiner Seite, mehrere sind wie die überfälligen Fristen ein Eintrag */
function baldAufgaben<T extends UebersichtFrist>(id: string, fristen: T[], mehrere: string, detail: (wann: string, frist: T) => string): Todo[] {
  const [erste] = fristen;
  if (!erste) return [];
  const tage = daysUntil(erste.datum);
  const gemeinsam = { id, frist: erste.datum, tone: tage <= 7 ? "warn" : "info", to: "/fristen" } as const;
  const wann = `${relativeDays(tage)} (${formatDate(erste.datum)})`;
  if (fristen.length === 1) return [{ ...gemeinsam, title: erste.titel, detail: detail(wann, erste), action: "Öffnen", href: erste.link }];
  return [{ ...gemeinsam, title: `${fristen.length} ${mehrere}`, detail: `Zuerst ${wann}: ${erste.titel}`, action: "Ansehen" }];
}

/** Verträge, die sich nur noch in den nächsten 30 Tagen kündigen lassen (#4050) */
export const vertragAufgaben = (fristen: (UebersichtFrist & { detail: string })[]): Todo[] =>
  baldAufgaben("vertraege-kuendigen", fristen, "Verträge bald zu kündigen", (wann, frist) => `${wann} · ${frist.detail}`);

/** Freigaben zum Abruf bei Bank oder Zahlungsdienstleister, die in den nächsten 30 Tagen ablaufen (#4221) */
export const freigabeAufgaben = (fristen: UebersichtFrist[]): Todo[] =>
  baldAufgaben("freigaben-erneuern", fristen.filter(laeuftNoch), "Freigaben bald zu erneuern", (wann) => `Läuft ${wann} ab`);

/**
 * Anders abgebucht als im Dauerbeleg (#4053), bis Beleg oder Dauerbeleg angepasst ist. Ein Umsatz steht mit beiden Beträgen
 * da, mehrere sind ein Eintrag mit dem ältesten; der Link führt zum Hinweis an diesem Umsatz
 */
export function dauerbelegAufgaben(umsaetze: UmsaetzeMitNeuemPreis | null): Todo[] {
  if (!umsaetze) return [];
  const { anzahl, preise } = umsaetze;
  const [preis, ...weitere] = preise;
  if (!preis) return [];
  const text =
    weitere.length === 0
      ? `Dauerbeleg ${preis.name}: ${formatEuro(preis.neu)} statt ${formatEuro(preis.bisher)}`
      : `${formatEuro(preis.neu)} abgebucht, Dauerbelege: ${preise.map((p) => `${p.name} (${formatEuro(p.bisher)})`).join(", ")}`;
  const am = formatDate(umsaetze.bookingDate);
  return [
    {
      id: "dauerbeleg-preis",
      title: anzahl === 1 ? text : `${anzahl} Abbuchungen anders als im Dauerbeleg`,
      detail: anzahl === 1 ? `Abgebucht am ${am}, Beleg noch nicht gebucht` : `Zuerst am ${am}: ${text}`,
      action: "Prüfen",
      tone: "info",
      to: "/bank",
      href: `/bank?konto=alle&umsatz=${umsaetze.umsatzId}`,
    },
  ];
}

/** Offene Belege (#3401): „N Belege zu prüfen“ führt zur Belegliste unter „Zu prüfen“ */
export function belegeAufgaben(offen: number): Todo[] {
  if (offen <= 0) return [];
  return [
    {
      id: "belege-offen",
      title: `${offen} ${offen === 1 ? "Beleg" : "Belege"} zu prüfen`,
      detail: "Noch nicht gebucht",
      action: "Öffnen",
      tone: "neutral",
      to: "/belege",
      href: "/belege?status=pruefen",
    },
  ];
}

/** Vorbereitete Zahlungserinnerungen (#4064): Sie gehen erst nach der Freigabe hinaus */
export function erinnerungsAufgaben({ bereit, nichtGesendet }: { bereit: number; nichtGesendet: number }): Todo[] {
  const anzahl = bereit || nichtGesendet;
  if (anzahl === 0) return [];
  const gescheitert = `${nichtGesendet} nicht gesendet, der Versand ist gescheitert`;
  return [
    {
      id: "zahlungserinnerungen",
      title: `${anzahl} ${anzahl === 1 ? "Zahlungserinnerung" : "Zahlungserinnerungen"} ${bereit > 0 ? "freigeben" : "nicht gesendet"}`,
      detail: bereit > 0 ? (nichtGesendet > 0 ? gescheitert : "Vorbereitet, noch nicht gesendet") : "Der Versand ist gescheitert",
      action: "Ansehen",
      tone: nichtGesendet > 0 ? "warn" : "info",
      to: "/rechnungen/mahnwesen/freigeben",
    },
  ];
}

const DOT = { info: "var(--info)", warn: "var(--warning)", neutral: "var(--text-subtle)" };

const RANG = { warn: 0, info: 1, neutral: 2 };
/** Eine Frist gilt als nah, wenn sie in so vielen Tagen endet oder schon vorbei ist */
export const FRIST_NAH_TAGE = 14;
const nah = (todo: Todo) => !!todo.frist && daysUntil(todo.frist) <= FRIST_NAH_TAGE;

/** Wie dringend: erst nahe Fristen, die früheste zuerst, dann Warnungen vor Hinweisen vor Anstehendem; sonst bleibt die Reihenfolge der Seite */
export const ordneAufgaben = (todos: Todo[]) =>
  [...todos].sort((a, b) => Number(!nah(a)) - Number(!nah(b)) || (nah(a) ? a.frist!.localeCompare(b.frist!) : 0) || RANG[a.tone] - RANG[b.tone]);

function Eintrag({ todo, zeitraum, onErledigen }: { todo: Todo; zeitraum: string; onErledigen: (id: string) => Promise<void> }) {
  const { busy, notice, run } = useAction();
  const inhalt = (
    <>
      <span className="todo-dot" style={{ background: DOT[todo.tone] }} />
      <span className="todo-body">
        <span className="todo-title">{todo.title}</span>
        <span className="small muted">{todo.detail}</span>
      </span>
      <span className="todo-action">{todo.action}</span>
    </>
  );
  const link = todo.href ? (
    // Ein Pfad vom Server (Seite einer Frist) passt in keins der Ziele von `to`, deshalb ein einfacher Link wie auf der Seite Fristen
    <a href={todo.href} className="todo">
      {inhalt}
    </a>
  ) : todo.to === "/kontakte/$id" ? (
    <Link to="/kontakte/$id" params={{ id: todo.kontakt ?? "" }} className="todo">
      {inhalt}
    </Link>
  ) : todo.to === "/rechnungen/$id" || todo.to === "/angebote/$id" || todo.to === "/auftragsbestaetigungen/$id" ? (
    <Link to={todo.to} params={{ id: todo.beleg ?? "" }} hash="mail-heading" className="todo">
      {inhalt}
    </Link>
  ) : (
    <Link to={todo.to} params={{ zeitraum }} search={todoSuche(todo)} className="todo">
      {inhalt}
    </Link>
  );
  const erledigen = todo.erledigen?.id ?? null;
  if (erledigen === null) return link;
  // Der Knopf steht neben dem Link, nicht darin: Ein Knopf im Link wäre kein gültiges Markup und würde beim Klick mitnavigieren.
  async function abhaken() {
    if (erledigen === null) return;
    await run(() => onErledigen(erledigen));
  }
  return (
    <div className="todo-zeile">
      {link}
      {notice ? (
        <span className="small" role="alert">
          {notice.text}
        </span>
      ) : (
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={busy}
          onClick={() => void abhaken()}
          title="Bescheid als geprüft abhaken"
          aria-label={`${todo.title} als geprüft abhaken`}
        >
          {busy ? "…" : "Geprüft"}
        </button>
      )}
    </div>
  );
}

/**
 * „Zu erledigen“ (#1253): die Einträge nach Dringlichkeit (`ordneAufgaben`), lange Listen gekürzt wie jede Liste (`TrimmedList`,
 * #355); nichts entfällt
 */
export function UebersichtAufgaben({ geordnet, zeitraum }: { geordnet: Todo[]; zeitraum: string }) {
  // Der Hook holt die Server Function; in den Tests ist sie gemockt, damit die Komponente ohne Datenbank läuft
  const onErledigen = useBescheidAbhaken();
  return (
    <section className="card" aria-labelledby="todo-heading">
      <h2 id="todo-heading">Zu erledigen</h2>
      {geordnet.length === 0 && <p className="muted">Alles erledigt.</p>}
      <TrimmedList
        items={geordnet}
        noun="Aufgaben"
        title="Zu erledigen"
        renderItem={(todo) => <Eintrag key={todo.id ?? todo.title} todo={todo} zeitraum={zeitraum} onErledigen={onErledigen} />}
      />
    </section>
  );
}
