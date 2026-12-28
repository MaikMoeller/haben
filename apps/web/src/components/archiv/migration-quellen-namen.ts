/* Namen der Umzugsquellen ohne Server-Funktionen und Hilfetexte, damit die Umzug-Route sie in validateSearch laden kann. */

/** Quellen mit API-Verbindung: Schlüssel speichern, entfernen, Abruf starten */
export const CONNECTED_SOURCES = ["lexoffice", "sevdesk", "fastbill", "moco", "papierkram"] as const;
export type ConnectedSource = (typeof CONNECTED_SOURCES)[number];

/** Alle Quellen; Accountable, BuchhaltungsButler, WISO und Papierkram-Export kennen keine API, dort gibt es nur den Datei-Upload */
export const MIGRATION_QUELLEN = [...CONNECTED_SOURCES, "accountable", "buchhaltungsbutler", "wiso", "papierkram-export"] as const;
export type Source = (typeof MIGRATION_QUELLEN)[number];
