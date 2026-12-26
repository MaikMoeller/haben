import { env } from "../env.ts";
import { definePlugin } from "nitro";
import { catchUpSevdeskContactNotes, catchUpSevdeskContactTags } from "../modules/archiv/index.ts";
import { resumeExtractionQueue, startExtractionRetries } from "../modules/belege/index.ts";
import { verwaisteAbschliessen } from "../modules/elster/index.ts";
import { startScheduler } from "../scheduler.ts";

// Hintergrundjobs (wiederkehrende Rechnungen) laufen im Serverprozess
export default definePlugin(() => {
  if (env().HABEN_READONLY) return;
  startScheduler();
  // Belege, die vor dem Neustart auf die KI-Auslesung warteten, kommen weiter der Reihe nach dran (#1735)
  void resumeExtractionQueue().catch((error: unknown) => console.error("Warteschlange der Belegauslesung", error));
  // Nach einem vorübergehenden Fehler liest Haben den Beleg nach der eingestellten Wartezeit erneut aus (#3627)
  startExtractionRetries();
  // Übermittlungen an ELSTER, die ein Neustart abbrach, bleiben nicht auf „läuft“ stehen (#1300); wiederholt wird nichts
  void verwaisteAbschliessen().catch((error: unknown) => console.error("ELSTER-Aufträge nach dem Neustart", error));
  // Tags aus einem Umzug von sevDesk, der vor den Tags in Haben fertig war, einmal an die Kontakte (#2377)
  void catchUpSevdeskContactTags().catch((error: unknown) => console.error("Tags aus sevDesk", error));
  // Dasselbe für die Notizen an Kontakten (#2378)
  void catchUpSevdeskContactNotes().catch((error: unknown) => console.error("Notizen aus sevDesk", error));
});
