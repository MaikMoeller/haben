import { TagsCard } from "../../components/TagsCard.tsx";
import { UnitsCard } from "../../components/UnitsCard.tsx";

/** Einstellungen › Stammdaten (#2377): Tags und Einheiten, beides Listen, die man in Kontakten und Belegen wählt */
export function StammdatenBereich({ tags, units }: { tags: Parameters<typeof TagsCard>[0]["tags"]; units: Parameters<typeof UnitsCard>[0]["units"] }) {
  return (
    <>
      <TagsCard tags={tags} />
      <UnitsCard units={units} />
    </>
  );
}
