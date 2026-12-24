import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { dateiEinmal } from "../lib/datei-einmal.ts";
import { formatDate } from "../lib/format.ts";
import { previewForeignAdoption } from "../server/functions/fremdrechnung.ts";
import type { UebernahmeArt } from "../server/modules/rechnungen/index.ts";
import { SoWirdGebuchtAbschnitt, type VorschauErgebnis } from "./Buchungsvorschau.tsx";

/**
 * „So wird gebucht“ vor dem Übernehmen aus einem Fremdsystem (#3743): Buchungstag, Konten und Summen aus dem Stand des
 * Formulars (fremdrechnung-vorschau.ts). `angaben` sind dieselben, die „Übernehmen“ schickt.
 */
export function ForeignBookingPreview({
  file,
  art,
  angaben,
  stand = 0,
  vorab,
}: {
  file: File;
  art: UebernahmeArt;
  angaben: object | null;
  /** Zählt Änderungen, die nicht in den Angaben stehen (Kontakt über den Stift geändert), damit neu gerechnet wird */
  stand?: number;
  /** Was statt der Buchungen dasteht, solange es nichts zu rechnen gibt */
  vorab?: string | undefined;
}) {
  const [offen, setOffen] = useState(false);
  const vorschau = useServerFn(previewForeignAdoption);

  // Das PDF geht nicht nach jeder Eingabe neu hoch; was der Server schon hat, merkt sich `hole` je Datei
  const [hole] = useState(() =>
    dateiEinmal(async (datei, kennung, angaben: unknown) => {
      const form = new FormData();
      if (datei) form.set("file", datei);
      form.set("vorschau", JSON.stringify({ art, angaben, datei: kennung }));
      return vorschau({ data: form });
    }),
  );

  async function rechne(eingabe: string): Promise<VorschauErgebnis> {
    const ergebnis = await hole(file, JSON.parse(eingabe)[0]);
    if ("problem" in ergebnis) return { problem: ergebnis.problem };
    return {
      ...ergebnis,
      buchungen: ergebnis.buchungen.map((b, i) => ({ schluessel: `uebernahme-${i}`, titel: `${b.titel} am ${formatDate(b.datum)}`, zeilen: b.zeilen })),
    };
  }

  return (
    <SoWirdGebuchtAbschnitt
      offen={offen}
      onOffen={setOffen}
      ebene={3}
      eingabe={JSON.stringify([angaben, stand])}
      rechne={rechne}
      vorab={vorab}
      ausfall="Die Vorschau lässt sich gerade nicht rechnen. Übernehmen geht trotzdem."
    />
  );
}
