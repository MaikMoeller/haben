import { fristUeberfaellig, tageBis } from "@haben/core";
import { relativeDays } from "../lib/format.ts";
import { Status } from "./Status.tsx";

/**
 * Zustand einer Frist auf der Seite Fristen: erledigt, Hinweis (Haben prüft es nicht), offen und nach dem Datum überfällig
 * (DESIGN.md › Status); ab 7 Tagen vorher dringend. Die Auskunft steht in derselben Zeile, damit die Tabelle einzeilig bleibt
 */
export function FristStatus({
  frist,
  today,
  erledigt = "Erledigt",
}: {
  frist: { status: "offen" | "erledigt" | "hinweis"; datum: string };
  today: string;
  /** Das Wort für eine erledigte Frist */
  erledigt?: string;
}) {
  const tage = tageBis(frist.datum, today);
  if (frist.status === "erledigt")
    return (
      <Status tone="ok" inline edge>
        {erledigt}
      </Status>
    );
  if (frist.status === "hinweis")
    return (
      <Status tone="info" detail={relativeDays(tage)} inline edge>
        Hinweis
      </Status>
    );
  return (
    <Status tone={tage <= 7 ? "warn" : "neutral"} emphasis={tage <= 7 ? "urgent" : undefined} detail={relativeDays(tage)} inline edge>
      {fristUeberfaellig(frist, today) ? "Überfällig" : "Offen"}
    </Status>
  );
}
