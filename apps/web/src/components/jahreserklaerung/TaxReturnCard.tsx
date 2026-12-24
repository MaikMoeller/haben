import type { ReactNode } from "react";
import type { FilingState } from "../../lib/elster.ts";
import { Status } from "../Status.tsx";
import { StatusPopover } from "../StatusPopover.tsx";

export interface CardIssues {
  /** Was die Abgabe sperrt */
  warnings: number;
  /** Was nur Auskunft ist */
  hints: number;
  content: ReactNode;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Wie viel zu klären ist; Hinweise zählt die Karte nur, wenn nichts sperrt, im Popover stehen immer alle */
function issuesLabel({ warnings, hints }: CardIssues): string | undefined {
  if (warnings > 0) return count(warnings, "Warnung", "Warnungen");
  return hints > 0 ? count(hints, "Hinweis", "Hinweise") : undefined;
}

/** Wie viel zu klären ist, als Status ohne Auskunft (auch für die Kachel eines Betriebs, die ein Knopf ist); null, wenn es nichts gibt */
export function issuesCount(issues: CardIssues) {
  const label = issuesLabel(issues);
  if (!label) return null;
  return issues.warnings > 0 ? (
    <Status tone="warn" emphasis="notice" inline>
      {label}
    </Status>
  ) : (
    <Status tone="info" inline>
      {label}
    </Status>
  );
}

/** Was zu klären ist, als Status zum Anklicken; null, wenn es nichts gibt */
function IssuesStatus({ name, issues }: { name: string; issues: CardIssues }) {
  const status = issuesCount(issues);
  if (!status) return null;
  return (
    <StatusPopover status={status} title={`Offene Punkte: ${name}`}>
      {issues.content}
    </StatusPopover>
  );
}

/**
 * Eine Erklärung als Karte (DESIGN.md › Ablauf): links Name, Stand, Ergebnis und unten bündig die Abgabe, rechts nur die
 * Rechnung mit dem Ergebnis als letzter Zeile.
 */
export function TaxReturnCard({
  id,
  name,
  title,
  state,
  issues,
  result,
  submission,
  figures,
}: {
  id: string;
  /** Voller Name der Erklärung für Screenreader, etwa „Umsatzsteuererklärung“ */
  name: string;
  /** Kurzer Name neben dem Stand, etwa „Umsatzsteuer“ */
  title: string;
  /** Stand der Abgabe; null, wenn Haben ihn nicht kennt */
  state: FilingState | null;
  issues: CardIssues;
  /** Das Ergebnis der Rechnung mit seinem Namen, damit es niemand für etwas anderes hält; null, solange es nicht gerechnet ist */
  result: { label: string; value: string } | null;
  submission: ReactNode;
  figures: ReactNode;
}) {
  // Ein Zustand, ein Wort: Solange etwas zu klären ist, steht das statt „Offen“; nach der Abgabe steht es darunter
  const open = !state?.done;
  const points = issues.warnings + issues.hints > 0 ? <IssuesStatus name={name} issues={issues} /> : null;
  return (
    <section className="card tax-return jump-target" id={id} aria-label={name}>
      <div className="tax-return-filing">
        <div className="tax-return-head">
          <h2>{title}</h2>
          {state?.done && (
            <Status tone="ok" inline detail={state.detail}>
              {state.text}
            </Status>
          )}
          {open && (points ?? (state && <Status inline>{state.text}</Status>))}
        </div>
        {result && (
          <p className="tax-return-result">
            <span>{result.label}:</span> <span className="amount">{result.value}</span>
          </p>
        )}
        {!open && points}
        <div className="stack tax-return-submission">{submission}</div>
      </div>
      <div className="tax-return-figures">{figures}</div>
    </section>
  );
}
