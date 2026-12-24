import { useNavigate, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import type { useAction } from "../lib/use-action.ts";
import { deleteContactFn } from "../server/functions/contacts.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";

type Props = { contact: { id: string; name: string } } & Pick<ReturnType<typeof useAction>, "busy" | "run" | "setNotice">;

/** „Löschen“ am Kontakt mit Rückfrage (#3830); die Seite zeigt den Knopf nur, solange nichts auf den Kontakt verweist */
export function DeleteContactButton({ contact, busy, run, setNotice }: Props) {
  const router = useRouter();
  const navigate = useNavigate();
  const remove = useServerFn(deleteContactFn);
  const [open, setOpen] = useState(false);

  async function loeschen() {
    const ok = await run(async () => {
      try {
        await remove({ data: { id: contact.id } });
      } catch (error) {
        // Inzwischen verweist etwas auf den Kontakt: Mit dem neuen Stand verschwindet der Knopf, die Meldung bleibt
        await router.invalidate({ sync: true });
        throw error;
      }
      // ignoreBlocker: Was im Formular noch ungespeichert steht, ist mit dem Kontakt hinfällig
      await navigate({ to: "/kontakte", ignoreBlocker: true });
    });
    // Mit dem Knopf ist auch der Fokus weg, er geht auf die Meldung
    if (!ok) setNotice((notice) => notice && { ...notice, fokus: true });
  }

  return (
    <>
      <button type="button" className="btn btn-danger" disabled={busy} onClick={() => setOpen(true)}>
        Löschen
      </button>
      <ConfirmDialog
        open={open}
        title={`Kontakt „${contact.name}“ löschen?`}
        confirmLabel="Löschen"
        danger
        onConfirm={() => void loeschen()}
        onClose={() => setOpen(false)}
      >
        <p>
          Am Kontakt hängt nichts, weder eine Rechnung noch ein Beleg. Seine Ansprechpartner löscht Haben mit. Das lässt sich nicht rückgängig machen; der
          letzte Stand bleibt im Änderungsprotokoll.
        </p>
      </ConfirmDialog>
    </>
  );
}
