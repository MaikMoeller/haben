import type { ReactNode } from "react";
import { type Aufklappen, EinklappAbschnitt } from "./firma/EinklappAbschnitt.tsx";

/** Karte mit Überschrift oder, mit `aufklappen`, ein Abschnitt in einem `Accordion` (#355) */
export function KarteOderAbschnitt({
  id,
  titel,
  kurz,
  aufklappen,
  children,
}: {
  id: string;
  titel: string;
  kurz: string;
  aufklappen: Aufklappen | undefined;
  children: ReactNode;
}) {
  if (!aufklappen) {
    return (
      <section className="card" aria-labelledby={id}>
        <h2 id={id}>{titel}</h2>
        {children}
      </section>
    );
  }
  return (
    <EinklappAbschnitt id={id} titel={titel} kurz={kurz} ebene={2} {...aufklappen}>
      {children}
    </EinklappAbschnitt>
  );
}
