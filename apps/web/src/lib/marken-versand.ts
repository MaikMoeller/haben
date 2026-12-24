/* Eigene E-Mail-Angaben eines Markenprofils (#245): Wo sie fehlen, gelten Absender und Vorlagen aus dem E-Mail-Versand. */

export const hatAbsender = (p: { mailFromAddress: string; mailFromName: string; mailReplyTo: string }) =>
  Boolean(p.mailFromAddress || p.mailFromName || p.mailReplyTo);

export const hatVorlagen = (p: { mailTemplates: object }) => Object.keys(p.mailTemplates).length > 0;
