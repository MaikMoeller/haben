import { UserError } from "../../errors.ts";
import type { BookingIssue } from "./buchungsreife.ts";

/**
 * Fehler an Belegen, die die Person lesen soll; eigene Datei, damit die Teile von documents.ts ihn ohne Ring importieren.
 * `hinweise` nennt beim Buchen jeden Grund einzeln mit seinem Feld, so wie sie zusammen in der Meldung stehen; die REST-API
 * gibt sie als `issues` aus (alsAblehnung).
 */
export class DocumentError extends UserError {
  readonly hinweise: readonly BookingIssue[];

  constructor(message?: string, { hinweise = [], ...options }: ConstructorParameters<typeof UserError>[1] & { hinweise?: readonly BookingIssue[] } = {}) {
    super(message, { felder: hinweise.flatMap(({ feld }) => (feld ? [feld] : [])), ...options });
    this.hinweise = hinweise;
  }
}
