import { formatEuro, type PrivateUseMonth } from "@haben/core";
import type { BatteryView } from "./AssetBattery.tsx";

/** Entnahme und Umsatzsteuer beim Bearbeiten eines Firmenwagens, nach der ersten AfA in AssetPrivateUseBooked. */
export function AssetPrivateUsePreview({ monthly, battery }: { monthly: PrivateUseMonth; battery: BatteryView }) {
  return (
    <p className="small muted" style={{ margin: 0 }}>
      {/* Nur der gerechnete Satz wird beim Tippen angesagt, nicht die festen Sätze danach */}
      <span aria-live="polite">
        {"Je Monat "}
        <span className="amount">{formatEuro(monthly.withdrawal)}</span>
        {" Entnahme"}
        {battery.deduction ? (
          <>
            {" (Listenpreis abzüglich "}
            <span className="amount">{formatEuro(battery.deduction)}</span>
            {" für die Batterie)"}
          </>
        ) : battery.offered ? (
          " (ohne Batterieabschlag)"
        ) : null}
        {monthly.vat ? (
          <>
            {", Umsatzsteuer "}
            <span className="amount">{formatEuro(monthly.vat)}</span>
            {" auf "}
            <span className="amount">{formatEuro(monthly.vatBase)}</span>
            {` (1\u00a0% des ${battery.deduction ? "vollen " : ""}Listenpreises abzüglich 20\u00a0%)`}
          </>
        ) : null}
        .
      </span>{" "}
      {monthly.vat > 0 && "Die Umsatzsteuer kommt in die Voranmeldung. "}Gebucht wird mit der AfA zum Jahresende.
    </p>
  );
}
