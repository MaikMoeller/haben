import { createContext, useContext } from "react";

/**
 * Markenprofil, dessen Gestaltung gerade bearbeitet wird (#245): in den Einstellungen das gewählte, im Editor das des
 * Belegs; null = Standardprofil. Logo, Briefpapier, Farbe, Fußzeile und Layouts speichern in dieses Profil.
 */
export const MarkenprofilKontext = createContext<string | null>(null);

export const useMarkenprofil = () => useContext(MarkenprofilKontext);

/** Adresse eines Bilds des Profils, etwa /api/logo */
export const profilAdresse = (url: string, profil: string | null) => (profil ? `${url}?profil=${profil}` : url);
