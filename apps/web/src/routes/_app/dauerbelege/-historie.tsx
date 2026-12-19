import { formatEuro } from "@haben/core";
import { belegZustand } from "../../../lib/belegliste.ts";

export function HistorieAngaben(beleg: {
  status: "neu" | "gebucht" | "wartend";
  gross: number;
  cancelledOn: string | null;
  abgelegtAm?: string | Date | null;
  inVorlage?: boolean | null;
}) {
  const zustand = belegZustand(beleg);
  return (
    <>
      <div className="small">
        {beleg.cancelledOn
          ? "Storniert"
          : zustand === "gebucht"
            ? "Gebucht"
            : zustand === "wartend"
              ? "Wartend"
              : zustand === "abgelegt"
                ? "Abgelegt"
                : zustand === "in_vorlage"
                  ? "In Vorlage übernommen"
                  : "Zu prüfen"}
      </div>
      <div className="num">{beleg.status === "wartend" ? "–" : formatEuro(beleg.gross)}</div>
    </>
  );
}
