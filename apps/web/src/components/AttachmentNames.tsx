import { useId } from "react";

/**
 * Dateinamen der Anhänge im Versandformular und im Mail-Protokoll. Mehrere stehen als Liste untereinander: Mit dem Betrieb
 * (#2535) sind sie lang, können ein Komma enthalten und liefen in einer Zeile ineinander.
 */
export function AttachmentNames({ names }: { names: string[] }) {
  const id = useId();
  if (names.length === 0) return null;
  return (
    <div className="small muted" style={{ overflowWrap: "anywhere" }}>
      {names.length === 1 ? (
        `Anhang: ${names[0]}`
      ) : (
        <>
          <span id={id}>Anhänge:</span>
          <ul className="stack" style={{ gap: 8, listStyle: "none", margin: "4px 0 0", padding: 0 }} aria-labelledby={id}>
            {names.map((name, i) => (
              // Zwei Anhänge können gleich heißen
              <li key={`${i}:${name}`}>{name}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
