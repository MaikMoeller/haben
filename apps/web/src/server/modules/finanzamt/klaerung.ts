import { kapestAbgabe } from "../ausschuettung/index.ts";
import { type Abgabearten, type Klaerung, klaereUebermittlung } from "../elster/index.ts";
import { jahreserklaerungAbgabe } from "../jahreserklaerung/index.ts";
import { lstaAbgabe, lstbAbgabe } from "../lohn/index.ts";
import { dauerfristAbgabe, ustvaAbgabe, zmAbgabe } from "../umsatzsteuer/index.ts";
import { nachrichtAbgabe } from "./finanzamt.ts";

/** Alles, was über das ELSTER-Gateway gesendet wird. Es steht hier, weil dieses Modul über allen liegt, die senden (schichten.ts) */
const ABGABEN: Abgabearten = {
  ustva: ustvaAbgabe,
  dauerfrist: dauerfristAbgabe,
  zm: zmAbgabe,
  jahreserklaerung: jahreserklaerungAbgabe,
  lsta: lstaAbgabe,
  lstb: lstbAbgabe,
  kapest: kapestAbgabe,
  nachricht: nachrichtAbgabe,
};

/** Klärt eine unklare Übermittlung (#2941), gleich welcher Abgabe; gibt einen Hinweis aus dem Festschreiben zurück */
export const klaereAbgabe = (actor: string, klaerung: Klaerung): Promise<string | null> => klaereUebermittlung(actor, klaerung, ABGABEN);
