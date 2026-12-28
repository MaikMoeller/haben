import { artikelbildUrl } from "../lib/artikelbild.ts";
import type { LineState } from "../lib/editor-lines.ts";
import type { ActionMenuItem } from "./MoreActionsMenu.tsx";

type Bild = Pick<LineState, "imageSha256" | "hideImage">;

/** Bild des Artikels an der Position eines Angebots (#3342) */
export function LineImage({ line, nummer }: { line: Bild; nummer: string }) {
  if (!line.imageSha256) return null;
  return (
    <div className={line.hideImage ? "line-bild line-bild-aus" : "line-bild"}>
      <img className="artikelbild" src={artikelbildUrl(line.imageSha256)} alt={`Bild zu Position ${nummer}`} />
      {line.hideImage && <span className="small muted">Nicht im Angebot</span>}
    </div>
  );
}

/** Punkt im Menü `⋯` der Position; ohne Bild fehlt er */
export const lineImageActions = (line: Bild, change: (patch: Pick<LineState, "hideImage">) => void): ActionMenuItem[] =>
  line.imageSha256
    ? [{ key: "bild", label: line.hideImage ? "Bild einblenden" : "Bild ausblenden", onSelect: () => change({ hideImage: !line.hideImage }) }]
    : [];
