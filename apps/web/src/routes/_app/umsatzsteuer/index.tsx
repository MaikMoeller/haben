import { createFileRoute, redirect } from "@tanstack/react-router";
import { getOpenFilingPeriodKey } from "../../../server/functions/vat.ts";

export const Route = createFileRoute("/_app/umsatzsteuer/")({
  // Der älteste abgelaufene Zeitraum ab dem Beginn der Fristen (`voranmeldungenAb`), der weder gesendet noch vermerkt ist, wie bei den Fristen; nie der laufende (#2103)
  beforeLoad: async () => {
    throw redirect({
      to: "/umsatzsteuer/$zeitraum",
      params: { zeitraum: await getOpenFilingPeriodKey() },
    });
  },
});
