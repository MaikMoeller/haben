import { useEffect, useState } from "react";
import { type DocumentPreview, useDocumentPreview } from "./DocumentPreview.tsx";
import { FILE_PREVIEW } from "../lib/vorschau.ts";
import { Belegansicht } from "./Belegansicht.tsx";

/**
 * Wie beim Beleg (gleiche gemerkte Wahl und Breite): angeheftet neben dem Formular, sonst als Überblendung. Eine zweite
 * offene Karte zeigt ihr PDF nur als Überblendung.
 */
export function useUebernahmeVorschau(heftet: boolean): DocumentPreview {
  const preview = useDocumentPreview(FILE_PREVIEW, heftet);
  return heftet ? preview : { ...preview, canPin: false, pinned: false };
}

/** Die gewählte Datei in der Seitenansicht; „Öffnen“ zeigt sie aus dem Browser, immer als PDF, was auch immer drinsteht */
export function UebernahmeAnsicht({ file }: { file: File }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const neu = URL.createObjectURL(new Blob([file], { type: "application/pdf" }));
    setUrl(neu);
    return () => URL.revokeObjectURL(neu);
  }, [file]);
  return url && <Belegansicht quelle={{ art: "datei", datei: file }} oeffnen={url} />;
}
