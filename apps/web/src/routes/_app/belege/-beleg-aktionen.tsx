import { useNavigate, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type Ref, useImperativeHandle, useState } from "react";
import { istVorlagegrundlage } from "../../../lib/belegliste.ts";
import { BELEG_BUCHEN_GRUPPE } from "../../../lib/tastenkuerzel.ts";
import { useTastenkuerzel } from "../../../lib/use-tastenkuerzel.ts";
import { alsGutschriftUebernehmenFn } from "../../../server/functions/beleg-gutschrift.ts";
import { ablegenDocumentFn, ablegenZuruecknehmenFn } from "../../../server/functions/beleg-vorlage.ts";
import { bookDocumentFn, deleteDocumentFn, reextractDocument } from "../../../server/functions/documents.ts";
import { belegVerlangtGesellschafter } from "./-beleg-gesellschafter.ts";
import type { Detail } from "./-beleg-vorschau.tsx";
import type { DocumentFormState } from "./-beleg-zustand.ts";
import { eintragenWort, type WortZiel } from "./-beleg-wort.ts";

// Buchen, Löschen und neu Auslesen eines Belegs: Abläufe und Tastenkürzel; die Knöpfe stehen im Seitenkopf (-beleg-head.tsx)

/** Rückfragen und Abläufe zu Buchen, Löschen und neu Auslesen */
export function useBelegAktionen(f: DocumentFormState, data: Detail) {
  const { readOnly, running, dirty, busy, run, pruefen, mitFeldfehlern, version, persist } = f;
  const { document: doc, navigation } = data;
  const router = useRouter();
  const navigate = useNavigate();
  const book = useServerFn(bookDocumentFn);
  const remove = useServerFn(deleteDocumentFn);
  const reextract = useServerFn(reextractDocument);
  const ablegen = useServerFn(ablegenDocumentFn);
  const zuruecknehmen = useServerFn(ablegenZuruecknehmenFn);
  const vorlage = istVorlagegrundlage(data.zustand);
  const [confirming, setConfirming] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [ablegenOffen, setAblegenOffen] = useState(false);
  // GbR (#2540): Privat bezahlt oder mit Privatanteil gehört die Einlage bzw. Entnahme einem Gesellschafter
  const gesellschafterNoetig = belegVerlangtGesellschafter({
    gbr: data.gbrPartners !== null,
    payment: f.payment,
    privatanteilAmBeleg: data.privatanteilAmBeleg,
    positionen: f.positionen,
    basis: f.reverseCharge ? "netto" : f.basis,
  });
  const [partnerNumber, setPartnerNumber] = useState<number | undefined>(undefined);
  /**
   * Buchen; `weiter`: danach zum nächsten offenen Beleg („Buchen und weiter“ im Dialog, #1975), sonst auf dem Beleg
   * bleiben, etwa für den Bankabgleich. Jedes `navigate` hier mit `ignoreBlocker`, damit VerlassenNachfragen (#2763) nach dem
   * Speichern und Buchen nicht nachfragt, auch wenn `dirty` beim Aufruf noch der Stand vor dem Speichern wäre. Durch einen Test
   * gedeckt ist das nur beim Löschen; bei „Buchen und weiter“ ist es vorsorglich
   */
  const bookNow = (weiter: boolean) => {
    if (vorlage) return;
    void run(async () => {
      await mitFeldfehlern(async () => {
        if (dirty) await persist();
        await book({ data: { id: doc.id, version: version.current, gbrPartnerNumber: gesellschafterNoetig ? partnerNumber : undefined } });
      });
      // Weiter zum nächsten Beleg „Zu prüfen“; der gebuchte rückt in der Liste zu den gebuchten nach hinten
      if (weiter && navigation.nextOpenId) {
        await navigate({ to: "/belege/$id", params: { id: navigation.nextOpenId }, ignoreBlocker: true });
        return;
      }
      // Bis zum Ende neu laden: Die Felder bleiben bis zum Neuaufbau als gebuchter Beleg gesperrt (#1824)
      await router.invalidate({ sync: true });
      // Keiner mehr offen: Meldung mit Link zur Liste
      if (weiter) await navigate({ to: "/belege/$id", params: { id: doc.id }, search: { geprueft: true }, replace: true, ignoreBlocker: true });
    });
  };

  const deleteNow = () => {
    if (vorlage) return;
    void run(async () => {
      await remove({ data: doc.id });
      // Weiter zum nächsten Beleg „Zu prüfen“; sind keine mehr offen, zurück zur Liste statt auf einen gebuchten
      const next = navigation.nextOpenId;
      await navigate(next ? { to: "/belege/$id", params: { id: next }, ignoreBlocker: true } : { to: "/belege", ignoreBlocker: true });
    });
  };

  /** „Ablegen — kein Buchungsbeleg“ (#3298): Grund fester Wert, optionaler Freitext */
  const ablegenNow = (grund: string) => {
    void run(async () => {
      await ablegen({ data: { id: doc.id, ...(grund.trim() ? { grund: grund.trim() } : {}) } });
      setAblegenOffen(false);
      await router.invalidate({ sync: true });
    });
  };

  /** „Ablegen rückgängig“ (#3298) */
  const zuruecknehmenNow = () => {
    void run(async () => {
      await zuruecknehmen({ data: doc.id });
      await router.invalidate({ sync: true });
    });
  };

  /**
   * „Als Gutschrift übernehmen“ (#2584): Die Datei geht als wartende Ausgangsrechnung nach Rechnungen, das Formular öffnet
   * dort mit den Angaben aus dem Beleg. War dieselbe Datei schon übernommen, springt die Seite zur vorhandenen Rechnung.
   */
  const gutschrift = useGutschriftUebernehmen(doc.id, run);

  // Strg+Enter (Mac: ⌘+Enter) wie ein Klick auf „Buchen“, auch aus einem Eingabefeld; gebucht wird
  // erst im Dialog, nicht mit einem zweiten Strg+Enter, das den Hinweis überginge
  useTastenkuerzel(
    BELEG_BUCHEN_GRUPPE,
    {
      buchen: () => {
        if (!busy && !running && pruefen()) setConfirming(true);
      },
    },
    { aktiv: !readOnly && !vorlage },
  );

  const onReextract = () =>
    run(async () => {
      await reextract({ data: doc.id });
      // Ebenso: gesperrt, bis die Seite mit „KI liest aus“ steht
      await router.invalidate({ sync: true });
    });

  const gesellschafter = gesellschafterNoetig
    ? {
        partners: data.gbrPartners ?? [],
        value: partnerNumber,
        onChange: setPartnerNumber,
      }
    : null;
  return {
    confirming,
    setConfirming,
    confirmingDelete,
    setConfirmingDelete,
    ablegenOffen,
    setAblegenOffen,
    gutschrift,
    ablegenNow,
    zuruecknehmenNow,
    weiterMoeglich: navigation.nextOpenId !== null,
    gesellschafter,
    // Ohne gewählten Gesellschafter bleibt „Buchen“ im Dialog gesperrt
    buchenGesperrt: gesellschafterNoetig && partnerNumber === undefined,
    bookNow,
    deleteNow,
    onReextract,
  };
}

/** Ablauf zu „Als Gutschrift übernehmen“ (#2584); eigener Hook, damit useBelegAktionen nicht weiter wächst */
function useGutschriftUebernehmen(
  id: string,
  run: (work: () => Promise<unknown>) => Promise<boolean>,
): { offen: boolean; oeffnen: () => void; schliessen: () => void; now: () => void } {
  const router = useRouter();
  const navigate = useNavigate();
  const einliefern = useServerFn(alsGutschriftUebernehmenFn);
  const [offen, setOffen] = useState(false);
  const now = () => {
    setOffen(false);
    void run(async () => {
      const result = await einliefern({ data: { id } });
      if ("schonUebernommen" in result) {
        await router.invalidate({ sync: true });
        if (result.invoiceId) await navigate({ to: "/rechnungen/$id", params: { id: result.invoiceId } });
        else await navigate({ to: "/rechnungen" });
        return;
      }
      await navigate({ to: "/rechnungen", search: { uebernehmen: result.postfach } });
    });
  };
  return { offen, oeffnen: () => setOffen(true), schliessen: () => setOffen(false), now };
}

/**
 * Was der Seitenkopf am Formular auslöst. Das Formular baut sich nach dem Speichern mit `key` neu auf (#1824), der Kopf
 * und der Beleg daneben nicht: Sonst lüde das PDF bei jedem Speichern neu. Speichern geht über `form="beleg-form"`.
 */
export type BelegFormApi = {
  book: () => void;
  delete: () => void;
  reextract: () => void;
  ablegen: () => void;
  ablegenZuruecknehmen: () => void;
  /** Erhaltene Gutschrift als Ausgangsrechnung übernehmen (#2584) */
  gutschrift: () => void;
  /** Ein angeklicktes Wort der Vorschau in das Feld; false, wenn es dort nicht hineinpasst (#2289) */
  einfuegen: (ziel: WortZiel, wort: string) => boolean;
};

export function useBelegFormApi(api: Ref<BelegFormApi> | undefined, f: DocumentFormState, aktionen: ReturnType<typeof useBelegAktionen>) {
  const { pruefen } = f;
  const { setConfirming, setConfirmingDelete, onReextract, setAblegenOffen, zuruecknehmenNow, gutschrift } = aktionen;
  useImperativeHandle(api, () => ({
    book: () => {
      // Der Knopf bleibt aktiv; fehlt etwas, springt der Fokus zum ersten Problem (useSubmitCheck). Im GbR-Dialog
      // bleibt „Buchen“ gesperrt, bis der Gesellschafter gewählt ist; `buchenGesperrt` sperrt ihn dort, nicht diesen Weg.
      if (pruefen()) setConfirming(true);
    },
    delete: () => setConfirmingDelete(true),
    reextract: () => void onReextract(),
    ablegen: () => setAblegenOffen(true),
    ablegenZuruecknehmen: () => void zuruecknehmenNow(),
    gutschrift: () => gutschrift.oeffnen(),
    einfuegen: (ziel, wort) => eintragenWort(f, ziel, wort),
  }));
}
