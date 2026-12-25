import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Icon } from "../Icon.tsx";
import type { CardIssues } from "./TaxReturnCard.tsx";
import type { Data } from "./typen.ts";

type Issue = Data["ust"]["issues"][number];

/** Ein Hinweis einer Erklärung; GmbH und UG verweisen auch auf den Jahresabschluss und die Angaben auf der Seite (`KapgHinweis`) */
export type TaxReturnIssue = Omit<Issue, "link"> & { link?: Issue["link"] | "/abschluss" | "#kapg-angaben" };

const LINK_LABEL = {
  "/einstellungen": "Zu den Einstellungen",
  "/anlagen": "Zu den Anlagen",
  "/umsatzsteuer": "Zur Umsatzsteuer",
  "/bank": "Zur Bank",
  "/pauschalen": "Zu den Pauschalen",
  "/abschluss": "Zum Jahresabschluss",
  "#kapg-angaben": "Zu den Angaben",
} as const;

type Aktionen = Partial<Record<NonNullable<Issue["aktion"]>, ReactNode>>;

/**
 * Die Hinweise einer Erklärung. Was die Abgabe sperrt, trägt Warnung (`alert`), für Screenreader mit dem Wort davor. Hat ein
 * Hinweis eine `aktion` und gibt die Seite dafür einen Knopf, steht der rechts statt des Links (DESIGN.md › Hinweis mit
 * Aktion, #2884).
 */
export function TaxReturnIssues({ issues, aktionen = {} }: { issues: readonly TaxReturnIssue[]; aktionen?: Aktionen | undefined }) {
  return (
    <>
      {issues.map((issue) => {
        const warnung = issue.tone === "fehler";
        const knopf = issue.aktion ? aktionen[issue.aktion] : null;
        return (
          <div key={issue.text} className={`banner banner-aktion${warnung ? "" : " banner-info"}`} role="status">
            <Icon name={warnung ? "alert" : "info"} />
            <span>
              {warnung && <span className="visually-hidden">Warnung: </span>}
              {issue.text}
            </span>
            {knopf ?? <IssueLink issue={issue} />}
          </div>
        );
      })}
    </>
  );
}

/** Hinweise für die Karte, Warnungen zuerst; dass das Jahr noch läuft, sagt die Seite oben */
export function cardIssues(issues: readonly TaxReturnIssue[], aktionen?: Aktionen): CardIssues {
  const shown = issues.filter((issue) => !issue.laufend);
  const warnings = shown.filter((issue) => issue.tone === "fehler");
  const hints = shown.filter((issue) => issue.tone !== "fehler");
  return { warnings: warnings.length, hints: hints.length, content: <TaxReturnIssues issues={[...warnings, ...hints]} aktionen={aktionen} /> };
}

/** Der Link eines Hinweises dorthin, wo er sich beheben lässt; ein Zeitraum oder Jahr führt auf den betroffenen statt auf den laufenden (#869, #3923) */
function IssueLink({ issue }: { issue: TaxReturnIssue }) {
  if (!issue.link) return null;
  if (issue.zeitraum) {
    return (
      <Link to="/umsatzsteuer/$zeitraum" params={{ zeitraum: issue.zeitraum }}>
        {LINK_LABEL[issue.link]}
      </Link>
    );
  }
  if (issue.link === "/einstellungen") {
    return (
      <Link
        to="/einstellungen"
        search={{ ...(issue.bereich && { bereich: issue.bereich }), ...(issue.feld && { feld: issue.feld }), ...(issue.betrieb && { betrieb: issue.betrieb }) }}
      >
        {issue.bereich === "firma"
          ? "Zu den Firmendaten"
          : issue.bereich === "konten"
            ? issue.betrieb
              ? "Zum Betrieb"
              : "Zu den Betrieben"
            : LINK_LABEL[issue.link]}
      </Link>
    );
  }
  if (issue.link === "/anlagen" && issue.jahr) {
    return (
      <Link to="/anlagen" search={{ jahr: issue.jahr }}>
        {LINK_LABEL[issue.link]}
      </Link>
    );
  }
  if (issue.link === "#kapg-angaben") return <a href={issue.link}>{LINK_LABEL[issue.link]}</a>;
  return (
    <Link to={issue.link} search={issue.link === "/bank" ? { konto: "alle" } : undefined}>
      {LINK_LABEL[issue.link]}
    </Link>
  );
}

/**
 * Warum der Knopf der Abgabe gesperrt ist, als Beschreibung am Knopf (DESIGN.md › Gesperrte Knöpfe); zu sehen ist es am
 * Status der Erklärung (`TaxReturnCard`). Ohne „bis … geklärt“: Manche Warnung hebt sich in Haben nie auf, etwa die
 * Nullerklärung, die nur über das ELSTER-Portal geht. Null, wenn nichts sperrt.
 */
export function sperrgrund(issues: readonly TaxReturnIssue[]): string | null {
  const warnungen = issues.filter((issue) => issue.tone === "fehler" && !issue.laufend).length;
  if (warnungen === 0) return null;
  return warnungen === 1 ? "Gesperrt wegen einer Warnung." : `Gesperrt wegen ${warnungen} Warnungen.`;
}
