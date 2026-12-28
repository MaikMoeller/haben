import { kuendigungstermin } from "@haben/core";
import { useServerFn } from "@tanstack/react-start";
import { KuendigungKarte } from "../../../components/KuendigungKarte.tsx";
import type { useAction } from "../../../lib/use-action.ts";
import { checkOffDauerbelegKuendigung, type getDauerbelegDetail, reopenDauerbelegKuendigung } from "../../../server/functions/dauerbelege.ts";

type Vorlage = Awaited<ReturnType<typeof getDauerbelegDetail>>["vorlage"];

const TEXTE = {
  ende: (tag: string) => `Dauerbeleg zum ${tag} enden lassen`,
  laeuftNoch: "Belege bis dahin entstehen noch.",
  fertig: "Bis dahin entsteht kein Beleg mehr, der Dauerbeleg ist damit beendet.",
};

/** Kündigungstermin eines nicht beendeten Dauerbelegs mit Laufzeit (#4050) */
export function DauerbelegKuendigung({ vorlage, heute, busy, run }: { vorlage: Vorlage; heute: string } & Pick<ReturnType<typeof useAction>, "busy" | "run">) {
  const abhaken = useServerFn(checkOffDauerbelegKuendigung);
  const oeffnen = useServerFn(reopenDauerbelegKuendigung);
  const termin = vorlage.status === "beendet" ? null : kuendigungstermin(vorlage, heute);
  if (!termin) return null;
  return <KuendigungKarte id={vorlage.id} nextDate={vorlage.nextDate} texte={TEXTE} {...{ termin, heute, busy, run, abhaken, oeffnen }} />;
}
