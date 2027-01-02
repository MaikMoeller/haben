import { sortTags } from "@haben/core";
import { useRef } from "react";
import { tagsInRow } from "../lib/tag-combobox.ts";
import { useScrolls } from "./ScrollTable.tsx";

/**
 * Tags zum Lesen (#2377, DESIGN.md › Tags): Pillen mit Haarlinie wie das Merkmal, aber in `--text`, denn ein Tag ist ein
 * Wert, den man selbst vergeben hat. In Zeilen einer Liste (`row`) höchstens drei, dahinter „+n“; der Screenreader hört
 * dort alle Namen. Ohne Tags zeichnet sie nichts.
 *
 * Die Zeile einer Liste ist ein Link, und sein Name entsteht aus dem Text: Ein `aria-label` an der Liste nähme dort die
 * Namen der Tags weg („Nordwerk GmbH Tags“), und aus den Pillen setzte der Browser sie ohne Trenner zusammen („Hamburg
 * Messe 2026“). Deshalb hört der Screenreader dort einen versteckten Satz, die Pillen sind nur zu sehen.
 */
export function TagList({ tags, row = false }: { tags: readonly { id: string; name: string }[]; row?: boolean }) {
  if (tags.length === 0) return null;
  return row ? <RowTags tags={tags} /> : <AllTags tags={tags} />;
}

function RowTags({ tags }: { tags: readonly { id: string; name: string }[] }) {
  const { shown, more } = tagsInRow(tags);
  return (
    <>
      <span className="visually-hidden"> Tags: {[...shown, ...more].map((tag) => tag.name).join(", ")} </span>
      <ul className="tag-list tag-list-row" aria-hidden="true">
        <Pills tags={shown} />
        {more.length > 0 && <li className="tag-more">+{more.length}</li>}
      </ul>
    </>
  );
}

/** Alle Tags; am Handy rollen sie im Seitenkopf waagerecht und nehmen dann den Fokus an, damit die Pfeiltasten den Rest zeigen (WCAG 2.1.1) */
function AllTags({ tags }: { tags: readonly { id: string; name: string }[] }) {
  const ref = useRef<HTMLUListElement>(null);
  const scrolls = useScrolls(ref);
  return (
    <ul ref={ref} className="tag-list" aria-label="Tags" tabIndex={scrolls ? 0 : undefined}>
      <Pills tags={sortTags(tags)} />
    </ul>
  );
}

function Pills({ tags }: { tags: readonly { id: string; name: string }[] }) {
  return tags.map((tag) => (
    <li key={tag.id} className="tag">
      <span className="tag-text">{tag.name}</span>
    </li>
  ));
}
