/** Text der PDF-Seiten für OpenAI-kompatible Dienste, einschließlich Seitenangaben und Kürzungshinweis. */
export const MAX_TEXT_CHARS = 40_000;

/** Der KI-Dienst ist ausgelastet oder startet noch (#3219); so allein am Beleg, wenn Haben selbst erneut ausliest */
export const KI_NICHT_BEREIT_KURZ = "KI-Dienst gerade nicht bereit.";

/** Gespeicherte Meldung dazu; an ihr erkennt der Beleg, dass es kein Fehler ist */
export const KI_NICHT_BEREIT = `${KI_NICHT_BEREIT_KURZ} Bitte später erneut auslesen.`;
