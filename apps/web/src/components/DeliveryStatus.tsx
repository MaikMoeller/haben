import type { DeliveryStatus as State } from "@haben/core";
import { Status, type StatusLook } from "./Status.tsx";

const LOOK: Record<State, StatusLook> = {
  none: { text: "Nicht geliefert" },
  partial: { text: "Teilgeliefert", tone: "info" },
  complete: { text: "Geliefert", tone: "ok" },
  cancelled: { text: "Storniert", tone: "danger" },
  restCancelled: { text: "Rest storniert", tone: "danger" },
};

/** Lieferstand einer Auftragsbestätigung (#2712), nach ihrem Storno (#4707) dieses, in Liste und Seitenkopf */
export function DeliveryStatus({ state }: { state: State }) {
  const { text, ...look } = LOOK[state];
  return <Status {...look}>{text}</Status>;
}
