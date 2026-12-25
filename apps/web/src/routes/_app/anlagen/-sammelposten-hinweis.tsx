import { Icon } from "../../../components/Icon.tsx";
import { type SammelpostenMischung, sammelpostenMischungText } from "../../../lib/sammelposten-mischung.ts";

/** Sammelposten und andere Abschreibung im selben Wirtschaftsjahr (#3923), mit mehreren Betrieben je Betrieb; sperrt nichts */
export function SammelpostenHinweis({ mischungen }: { mischungen: readonly SammelpostenMischung[] }) {
  const texte = mischungen.map((m) => sammelpostenMischungText(m));
  if (texte.length === 0) return null;
  return (
    <div className="banner banner-info" role="status">
      <Icon name="info" />
      {texte.length === 1 ? (
        <span>{texte[0]}</span>
      ) : (
        <ul className="banner-list">
          {texte.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
