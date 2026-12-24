import { LETZTES_ANLAGEDATUM } from "@haben/core";
import type { ComponentProps } from "react";
import { DatumFeld } from "./DatumFeld.tsx";

/** `DatumFeld` an Anlagen und geleasten Fahrzeugen: Tage nach Ende 2100 sind im Kalender gesperrt (#3804) */
export function AnlageDatumFeld(props: Omit<ComponentProps<typeof DatumFeld>, "max">) {
  return <DatumFeld {...props} max={LETZTES_ANLAGEDATUM} />;
}
