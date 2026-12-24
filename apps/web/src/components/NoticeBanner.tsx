import { useEffect } from "react";
import type { Notice } from "../lib/use-action.ts";
import { useRevealWhen } from "../lib/use-page-head.ts";

/** Ergebnis einer Aktion; Fehler als Alarm, alles andere als Status */
export function NoticeBanner({ notice }: { notice: Notice }) {
  const ref = useRevealWhen<HTMLDivElement>(notice?.ruhig ? null : notice);
  useEffect(() => {
    if (notice?.fokus) ref.current?.focus({ preventScroll: true });
  }, [notice, ref]);
  if (!notice) return null;
  return (
    <div
      ref={ref}
      tabIndex={notice.fokus && -1}
      className={`banner banner-${notice.tone}`}
      role={notice.tone === "danger" ? "alert" : "status"}
      style={{ overflowWrap: "anywhere", whiteSpace: "pre-line" }}
    >
      {notice.text}
    </div>
  );
}
