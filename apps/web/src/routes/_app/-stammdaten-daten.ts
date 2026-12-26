import { getTags } from "../../server/functions/tags.ts";
import { getUnits } from "../../server/functions/units.ts";

/** Bereich Stammdaten (#2377): Tags und eigene Einheiten */
export async function loadStammdaten() {
  const [units, tags] = await Promise.all([getUnits(), getTags()]);
  return { units, tags };
}
