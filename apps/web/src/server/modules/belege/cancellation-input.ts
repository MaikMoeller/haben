import { z } from "zod";

/** Angaben zum Storno eines Belegs, aus dem Dialog und für cancelDocument */
export const cancellationInputSchema = z.object({
  reason: z.string().trim().max(500).default(""),
  allocationIds: z.array(z.uuid()).default([]),
  /** Nur bei einer selbst ausgestellten Gutschrift (#1208): Tag, an dem der Lieferant widersprochen hat */
  objectedOn: z.iso.date().nullable().default(null),
});

export type CancellationInput = z.input<typeof cancellationInputSchema>;
