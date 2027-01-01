import type { ReactNode } from "react";

/** Farbe des Punkts und, ab „notice“, des Worts. Bedeutung siehe DESIGN.md, Abschnitt Status */
export type StatusTone = "neutral" | "ok" | "info" | "warn" | "danger";

/**
 * Wie laut der Status ist:
 * - ohne Angabe: ruhig, nur der Punkt trägt die Farbe (der Normalfall, auch Erledigtes und Storniertes)
 * - "notice": etwas ist zu tun, aber ohne Frist; das Wort steht in der Farbe
 * - "urgent": Frist überschritten oder in höchstens 7 Tagen, Geld steht aus, etwas ist fehlgeschlagen; mit Fläche
 */
export type StatusEmphasis = "notice" | "urgent";

export interface StatusProps {
  tone?: StatusTone;
  emphasis?: StatusEmphasis;
  /** Leerer Ring statt Punkt: noch nicht festgeschrieben (Entwurf) */
  draft?: boolean;
  /** Was der Status gerade heißt, etwa „fällig 23.11.“ oder „seit 40 Tagen“; im Seitenkopf in derselben Zeile */
  detail?: ReactNode;
  /** Auskunft in derselben Zeile statt darunter, für Fließtext und Kopfzeilen von Karten; im Seitenkopf von selbst */
  inline?: boolean;
  /** Steht rechts an der Kante einer Zeile, etwa in Karten: am Handy das Wort am Ende, die Auskunft davor (DESIGN.md › Status) */
  edge?: boolean;
  /** Der Punkt pulsiert: Gerade passiert etwas, etwa „Wird ausgelesen“ (DESIGN.md › Status) */
  pulse?: boolean;
  /**
   * Hinweis beim Überfahren und mit Tastaturfokus auf der Zeile, etwa worauf ein Beleg „Wartend“ wartet. Kein `title`:
   * Er ist nicht zu gestalten und nicht per Tastatur zu erreichen (DESIGN.md › Status); Screenreader lesen ihn mit
   */
  hinweis?: string;
  children: ReactNode;
}

/** Aussehen eines Status in einer Tabelle Zustand → Aussehen, etwa LOOK in InvoiceStatus */
export type StatusLook = { text: string } & Pick<StatusProps, "tone" | "emphasis" | "draft" | "pulse">;

/** Zustand eines Objekts: Punkt, Wort und eine Auskunft darunter */
export function Status({ tone = "neutral", emphasis, draft = false, detail, inline = false, edge = false, pulse = false, hinweis, children }: StatusProps) {
  const className = [
    "status",
    `status-${tone}`,
    emphasis && `status-${emphasis}`,
    draft && "status-draft",
    inline && "status-inline",
    edge && "status-edge",
    pulse && "status-pulse",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <span className={className}>
      {/* Das Wort in eigenem Element: Wo die Spalte zu schmal ist, endet es mit „…“ statt überzustehen */}
      <span className="status-label">
        <span className="status-text">{children}</span>
      </span>
      {detail != null && detail !== "" && (
        <>
          {/* Leerzeichen für Screenreader und Kopieren; im Flex-Container unsichtbar */} <span className="status-detail">{detail}</span>
        </>
      )}
      {hinweis && (
        <>
          {" "}
          <span className="status-tip">{hinweis}</span>
        </>
      )}
    </span>
  );
}

/**
 * Merkmal: Eigenschaft ohne Zustand, etwa „Lieferant“, eine Rolle oder „archiviert“: leise, ohne Punkt. Nicht zu
 * verwechseln mit den Tags, die man selbst vergibt (`TagList`)
 */
export function Badge({ children }: { children: ReactNode }) {
  return <span className="badge">{children}</span>;
}

/** Ergebnis eines Vorgangs im Protokoll (ELSTER, E-Mail): Erfolg ruhig, Fehler dringend */
export function OutcomeStatus({ ok, children }: { ok: boolean; children: ReactNode }) {
  return ok ? (
    <Status tone="ok" inline>
      {children}
    </Status>
  ) : (
    <Status tone="danger" emphasis="urgent" inline>
      {children}
    </Status>
  );
}
