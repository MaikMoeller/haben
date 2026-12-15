import { useState } from "react";
import { useAction } from "../../lib/use-action.ts";
import { Field } from "../Field.tsx";
import { NoticeBanner } from "../NoticeBanner.tsx";
import { NewTabLink } from "../NewTabLink.tsx";

/**
 * „Skript kopieren“ für ein Browser-Skript aus public/: lädt das Skript, setzt an der Marke die Daten von Haben ein (`data`,
 * als JSON) und legt es in die Zwischenablage; ohne Zwischenablage zum Markieren von Hand.
 */
export function ScriptCopy({ url, marker, data, manualLabel }: { url: string; marker: RegExp; data: () => Promise<unknown>; manualLabel: string }) {
  const action = useAction();
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState<string | null>(null);

  const copyScript = () =>
    action.run(async () => {
      const [script, inserted] = await Promise.all([fetch(url).then((r) => r.text()), data()]);
      if (!marker.test(script)) throw new Error("Das Skript hat keine Stelle für die Daten aus Haben.");
      const text = script.replace(marker, JSON.stringify(inserted));
      if (await copyText(text)) {
        setManual(null);
        setCopied(true);
      } else {
        setManual(text);
        action.setNotice({ tone: "info", text: "Der Browser lässt nicht in die Zwischenablage schreiben. Markiere das Skript unten und kopiere es von Hand." });
      }
    });

  return (
    <>
      <div className="actions">
        <button type="button" className="btn" onClick={() => void copyScript()} disabled={action.busy}>
          {copied ? "Kopiert" : "Skript kopieren"}
        </button>
        <NewTabLink className="btn" href={url}>
          Skript ansehen
        </NewTabLink>
      </div>
      {manual && (
        <Field label={manualLabel}>
          {(control) => (
            <textarea
              {...control}
              readOnly
              rows={6}
              spellCheck={false}
              value={manual}
              onFocus={(event) => event.currentTarget.select()}
              style={{ fontFamily: "monospace", fontSize: 12 }}
            />
          )}
        </Field>
      )}
      <NoticeBanner notice={action.notice} />
    </>
  );
}

/**
 * Text in die Zwischenablage. navigator.clipboard gibt es nur in einem sicheren Kontext (HTTPS oder localhost); eine
 * Instanz im Heimnetz über http://<IP> hat es nicht. Dann der ältere Weg über ein markiertes Textfeld; geht auch der
 * nicht, false, und die Seite zeigt das Skript zum Kopieren von Hand.
 */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // weiter mit dem älteren Weg
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
  }
}
