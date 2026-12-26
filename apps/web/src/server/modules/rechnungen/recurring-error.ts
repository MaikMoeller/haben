import { UserError } from "../../errors.ts";

export class RecurringError extends UserError {}

export class RecurringConflict extends RecurringError {}

/** Die Vorlage hat einen neueren Stand als der gelesene */
export class RecurringChanged extends RecurringError {}
