import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { abschlussText, aufteilen, type LaufDaten, ohneMailGruppen, PRUEFEN_JE_AUFRUF, type Pruefung, pruefText } from "../lib/freigabe.ts";
import { alleUmschalten, arbeiteInPaketen, freigeben, nachsenden } from "../lib/freigabe-ablauf.ts";
import { checkFreigabe, getFreigabe, resendFreigabe, runFreigabe } from "../server/functions/entwuerfe-freigeben.ts";
import { useArbeit } from "./use-arbeit.ts";

/**
 * Zustand eines Laufs (#2638): prüfen, auswählen, festschreiben und E-Mails nachholen. Was festgeschrieben ist, bleibt es
 * auch nach dem Anhalten.
 */
export function useFreigabe(lauf: LaufDaten, mailBereit: boolean) {
  const { quelle, datum } = lauf;
  const { fortschritt, notice, arbeite, anhalten } = useArbeit(() => getFreigabe({ data: { quelle, datum } }));
  const pruefen = useServerFn(checkFreigabe);
  const festschreiben = useServerFn(runFreigabe);
  const nachholen = useServerFn(resendFreigabe);
  const [pruefung, setPruefung] = useState<Pruefung[] | null>(null);
  const [abgewaehlt, setAbgewaehlt] = useState<ReadonlySet<string>>(new Set());
  const [sendenGewaehlt, setSenden] = useState(mailBereit);
  const [ergebnis, setErgebnis] = useState<Awaited<ReturnType<typeof freigeben>>["ergebnis"]>([]);
  const [mailFehler, setMailFehler] = useState<ReadonlyMap<string, string>>(new Map());

  // Der Zugang kann wegfallen, während die Seite offen ist
  const senden = sendenGewaehlt && mailBereit;
  const { waehlbar, ausgeschlossen } = aufteilen(lauf.entwuerfe, pruefung ?? [], senden);
  const auswahl = waehlbar.filter((e) => !abgewaehlt.has(e.id));

  async function onPruefen() {
    setPruefung(null);
    setErgebnis([]);
    setAbgewaehlt(new Set());
    const ids = lauf.entwuerfe.map((e) => e.id);
    await arbeite(
      "Entwürfe prüfen",
      ids.length,
      async (steuerung) => {
        const { fertig, ...ende } = await arbeiteInPaketen(ids, (teil) => pruefen({ data: { quelle, datum, ids: teil } }), PRUEFEN_JE_AUFRUF, steuerung);
        const text = pruefText(aufteilen(lauf.entwuerfe, fertig, senden));
        return { fertig, meldung: ende.fehler ?? abschlussText(text, ende), gelungen: !ende.fehler };
      },
      // Nur mit neuen Listen: Die gezeigten Beträge sind so nie älter als der geprüfte Stand, eine spätere Änderung lehnt der Server ab
      ({ fertig }, geladen) => geladen && fertig.length > 0 && setPruefung(fertig),
    );
  }

  const onFreigeben = () =>
    arbeite(
      senden ? "Festschreiben und senden" : "Festschreiben",
      auswahl.length,
      (steuerung) => freigeben({ lauf, auswahl, senden, aufruf: (data) => festschreiben({ data }), steuerung }),
      (ende) => {
        setPruefung(null);
        setErgebnis(ende.ergebnis);
        setMailFehler(ende.mailFehler);
      },
    );

  const onNachholen = (ids: string[]) =>
    arbeite(
      "E-Mails senden",
      ids.length,
      (steuerung) => nachsenden({ lauf, ids, aufruf: (data) => nachholen({ data }), steuerung }),
      (ende) => setMailFehler((vorher) => new Map([...vorher, ...ende.mailFehler])),
    );

  const umschalten = (id: string) =>
    setAbgewaehlt((vorher) => {
      const neu = new Set(vorher);
      if (!neu.delete(id)) neu.add(id);
      return neu;
    });
  const alle = () => setAbgewaehlt(alleUmschalten({ entwuerfe: lauf.entwuerfe, waehlbar, auswahl }));

  return {
    geprueft: pruefung !== null,
    waehlbar,
    ausgeschlossen,
    auswahl,
    umschalten,
    alle,
    senden,
    setSenden,
    fortschritt,
    anhalten,
    ergebnis,
    ohneMail: ohneMailGruppen(lauf.ohneMail, mailFehler),
    notice,
    onPruefen,
    onFreigeben,
    onNachholen,
  };
}
