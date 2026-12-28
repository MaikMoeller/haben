import { compactIban } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { useAction } from "../lib/use-action.ts";
import { saveZahlerIbanFn } from "../server/functions/bank-zahler-iban.ts";
import type { ZahlerIban } from "../server/modules/bank/index.ts";
import { BankverbindungSpeichernDialog } from "./BankverbindungSpeichernDialog.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";

/** Zahlung eines Kunden von einer IBAN, die sein Kontakt nicht kennt (#915): Sie kommt nie still dazu, nur über „Im Kontakt speichern“ */
export function ZahlerIbanAngebot({ transactionId, zahler }: { transactionId: string; zahler: ZahlerIban | null }) {
  const router = useRouter();
  const save = useServerFn(saveZahlerIbanFn);
  const { notice, setNotice } = useAction();
  const [dialog, setDialog] = useState(false);
  const deaktiviert = zahler?.bankverbindungen.some((b) => compactIban(b.iban) === zahler.iban);
  return (
    <>
      <NoticeBanner notice={notice} />
      {zahler && (
        // Die IBAN selbst steht oben am Umsatz
        <div className="history-row">
          <span className="small">
            {deaktiviert ? `Die IBAN ist im Kontakt „${zahler.contactName}“ deaktiviert.` : `Die IBAN steht nicht im Kontakt „${zahler.contactName}“.`}
          </span>
          <button type="button" className="btn btn-sm" onClick={() => setDialog(true)}>
            Im Kontakt speichern
          </button>
        </div>
      )}
      {zahler && dialog && (
        <BankverbindungSpeichernDialog
          iban={zahler.iban}
          kontoinhaber={zahler.kontoinhaber}
          kontaktName={zahler.contactName}
          bankverbindungen={zahler.bankverbindungen}
          alsWeitere="E-Rechnungen mit dieser IBAN gehen ohne weitere Prüfung dorthin."
          onSave={async (bankverbindung) => {
            await save({ data: { transactionId, kontakt: { id: zahler.contactId, version: zahler.contactVersion }, bankverbindung } });
            await router.invalidate({ sync: true });
            setNotice({ tone: "ok", text: `Die IBAN steht jetzt im Kontakt „${zahler.contactName}“.`, fokus: true });
          }}
          onClose={() => setDialog(false)}
        />
      )}
    </>
  );
}
