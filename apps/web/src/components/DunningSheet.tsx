import { renderDunningPreview } from "../server/functions/dunning.ts";
import { type DesignDraft, FontPreviewNote, sheetRevision } from "./DesignPanel.tsx";
import { RenderedSheet } from "./RenderedSheet.tsx";

/** Das gesetzte Blatt der Mahnung mit der ungespeicherten Gestaltung samt Probe */
export function DunningSheet({
  input,
  logo,
  draft,
  claim,
}: {
  input: Omit<Parameters<typeof renderDunningPreview>[0]["data"], "design">;
  logo: string | null;
  draft: DesignDraft;
  /** Stand der Forderung auf dem Server; ändert er sich, setzt die Vorschau das Blatt neu */
  claim: readonly unknown[];
}) {
  return (
    <RenderedSheet
      label="Vorschau der Mahnung"
      render={renderDunningPreview}
      revision={JSON.stringify([sheetRevision(logo, draft), claim])}
      input={{ ...input, design: draft.sheetInput }}
      note={<FontPreviewNote draft={draft} />}
      previewing={draft.preview !== null}
    />
  );
}
