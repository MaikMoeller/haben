import { migrationsstand } from "./migrationsstand.ts";
import { bericht, nummern } from "./warteschlange.ts";

const folge = nummern(process.env.MIGRATIONSFOLGE);
const pause = nummern(process.env.MIGRATIONSPAUSE);
const { stand, prs } = migrationsstand();
console.log(bericht(prs, stand, folge, pause));
