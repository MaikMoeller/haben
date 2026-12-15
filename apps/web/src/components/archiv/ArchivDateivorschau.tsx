import type { ArchivSeitenquelle } from "../../lib/belegseiten.ts";
import { Belegansicht } from "../Belegansicht.tsx";

/**
 * Datei eines Altbelegs oder Auftrags im Archiv: PDF und Bild in der Belegansicht wie ein Beleg, die Seiten eines PDF aus
 * der Archivquelle `archiv`; sonst (XML) im Rahmen ohne Rechte.
 */
export function ArchivDateivorschau({
  datei,
  src,
  archiv,
}: {
  datei: { id: string; filename: string; mimeType: string };
  src: string;
  archiv: ArchivSeitenquelle;
}) {
  if (datei.mimeType === "application/pdf") {
    return <Belegansicht key={datei.id} quelle={{ art: "pdf", belegId: datei.id, archiv }} oeffnen={src} />;
  }
  if (datei.mimeType.startsWith("image/")) {
    return <Belegansicht key={datei.id} quelle={{ art: "bild", src, alt: `Datei ${datei.filename}` }} oeffnen={src} />;
  }
  return <iframe className="doc-preview" src={src} title={`Datei ${datei.filename}`} sandbox="" />;
}
