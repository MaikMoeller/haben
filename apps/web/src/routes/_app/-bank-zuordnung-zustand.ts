import { amountError, formatDecimal, isKapitalgesellschaft, parseEuro, type Rechtsform, startwertFuerBuchungsart, type ZahlungMitKorrektur } from "@haben/core";
import { getRouteApi } from "@tanstack/react-router";
import { type RefObject, useRef, useState } from "react";
import { BANK_ZUORDNEN_GRUPPE } from "../../lib/tastenkuerzel.ts";
import { useTastenkuerzel } from "../../lib/use-tastenkuerzel.ts";
import { type DarlehenOptionen, type DarlehenWahl, darlehenWahlFuer } from "../../components/DarlehenFelder.tsx";
import { type KategorieOptionen, type KategorieWahl, kategorieWahlFuer, steuerfreieKategorieFehler } from "../../components/KategorieFelder.tsx";
import { ueberzahlungFuer } from "../../components/UeberzahlungFelder.tsx";
import type { OffeneUeberzahlung } from "../../server/modules/bank/index.ts";
import { BEZUGSJAHR_FEHLER, type SteuerOptionen, type SteuerWahl, steuerangabe, steuerWahlFuer } from "../../components/SteuerFelder.tsx";
import type { AufzuhebendeZuordnung } from "../../components/ZuordnungAufheben.tsx";
import { useSubmitCheck } from "../../lib/use-submit-check.ts";
import { gebuehrMoeglich, gebuehrPaar, useGebuehrWahl } from "../../components/BankGebuehr.tsx";
import { type Data, type Detail, type DirectChoice, itemTarget, type Korrektur, passendeKorrektur, type RestArt, restAngebot } from "./-bank-daten.ts";
import { useZuordnungsAufrufe } from "./-bank-zuordnung-aufrufe.ts";
import { useAusfuehren } from "./-bank-zuordnung-ausfuehren.ts";
import { zuordnung } from "./-bank-zuordnung-buchung.ts";
import { reassignmentError, reassignmentId } from "./-bank-wiederzuordnung.tsx";
import { darlehenVorgabe, gelernteKostenwahl, kostenGruppe, sichtbareKostenwahl, type BankKostenwahl } from "./-bank-kostenstellen.tsx";

/*
 * Zustand und Abläufe der Zuordnung eines Bankumsatzes (AllocationPanel in -bank-zuordnung.tsx): was gewählt ist, was
 * daraus gebucht würde, und die Aufrufe, die buchen. Die Teile der Oberfläche bekommen das als ein Objekt `Zuordnung`.
 */

const bankRoute = getRouteApi("/_app/bank");

export type Optionen = {
  directKinds: Data["directKinds"];
  steuerOptionen: SteuerOptionen;
  darlehenOptionen: DarlehenOptionen;
  kategorieOptionen: KategorieOptionen;
  /** Überzahlung eines Kunden und ihre Rückzahlung (#2333); auf einem privaten Konto nicht angeboten */
  ueberzahlungOptionen: { angeboten: boolean; offen: OffeneUeberzahlung[] };
  kostenstellen: Data["kostenstellen"];
  kostenVorgabe: BankKostenwahl;
};

type Modus = "best" | "other" | "direct" | "split";

/** Was gewählt ist: Art der Zuordnung, Rechnung oder Beleg, Buchungsart mit ihren Angaben und Betrag */
function useWahl(
  detail: Detail,
  { directKinds, steuerOptionen, darlehenOptionen, kategorieOptionen, ueberzahlungOptionen, kostenVorgabe, kostenstellen }: Optionen,
  rechtsform: Rechtsform,
) {
  const { transaction: tx, suggestions, candidates, direct } = detail;
  const best = suggestions[0];
  // Ein Rechnungstreffer geht vor; sonst beginnt die Rechnungsauswahl, auch ohne offene Posten. Direktbuchungen sind eine bewusste Wahl.
  const [mode, setMode] = useState<Modus>(best ? "best" : "other");
  const [candidate, setCandidate] = useState(best ? `${best.item.type}:${best.item.id}` : "");
  // Startwert aus dem Angebot des Kontos (#873): Auf einem privaten Konto fehlen die gesperrten Arten, ein fester
  // Startwert würde dort vom Server abgelehnt. Eine gelernte Kategorie steht nicht im Angebot und bleibt stehen (#295)
  const angeboteneArten = directKinds.map((k) => k.value);
  const [directKind, setDirectKind] = useState<DirectChoice>(() => startwertFuerBuchungsart(direct?.kind, angeboteneArten) as DirectChoice);
  const [partnerNumber, setPartnerNumber] = useState<number>();
  const [steuer, setSteuer] = useState<SteuerWahl>(() => steuerWahlFuer(steuerOptionen, tx.bookingDate));
  const [darlehen, setDarlehenWahl] = useState<DarlehenWahl>(() => darlehenWahlFuer(darlehenOptionen, tx.amount));
  // Eigene Wahl: Aus früheren Direktbuchungen Gelerntes überschreibt die Vorgabe des Darlehens nicht (#3672)
  const [darlehenKosten, setDarlehenKosten] = useState<BankKostenwahl>({});
  function setDarlehen(wert: DarlehenWahl) {
    if (wert.loanId !== darlehen.loanId) setDarlehenKosten({});
    setDarlehenWahl(wert);
  }
  const [overpaymentId, setOverpaymentId] = useState(() => ueberzahlungFuer(ueberzahlungOptionen.offen, tx));
  // Aus früheren Direktbuchungen derselben Gegenpartei gelernt (#295), sonst nach Richtung
  // Ein gelernter Vorschlag bringt sein eigenes Aufwandskonto aufgelöst mit (#270); die Wahl führt es als ID
  const [kategorie, setKategorie] = useState<KategorieWahl>(() => {
    const gelernt = direct?.kategorie;
    return gelernt
      ? { kategorie: gelernt.kategorie, steuersatz: gelernt.steuersatz, ownAccountId: gelernt.ownAccount?.id }
      : kategorieWahlFuer(kategorieOptionen, tx.amount);
  });
  const [amount, setAmount] = useState(formatDecimal(Math.abs(best?.amount ?? tx.open)));
  const [kostenwahl, setKostenwahl] = useState<BankKostenwahl>(() => gelernteKostenwahl(direct?.kosten, kostenstellen));
  // Eigene Wahl ohne Vorgabe (#4523): KOST1 und KOST2 an Privatem sind freiwillig
  const [privatKosten, setPrivatKosten] = useState<BankKostenwahl>({});
  /** Notiz zur Direktbuchung (#2438) */
  const [note, setNote] = useState("");
  /** Eigenes Zins- oder Privatkonto (#3593); ein gelernter Vorschlag bringt es mit */
  const [direktkontoId, setDirektkontoId] = useState(direct?.ownAccount?.id);
  const parsedAmount = parseEuro(amount);
  const signedAmount = parsedAmount === null ? null : Math.sign(tx.amount) * Math.abs(parsedAmount);
  const selectedCandidate = candidates.find((c) => `${c.type}:${c.id}` === candidate);
  const kosten = {
    darlehen: { wert: darlehenKosten, vorgabe: darlehenVorgabe(kostenstellen, darlehenOptionen.loans, darlehen.loanId), onChange: setDarlehenKosten },
    privat: { wert: privatKosten, vorgabe: {}, onChange: setPrivatKosten },
    konto: { wert: kostenwahl, vorgabe: kostenVorgabe, onChange: setKostenwahl },
  }[kostenGruppe(directKind)];
  return {
    best,
    mode,
    setMode,
    candidate,
    setCandidate,
    directKind,
    setDirectKind,
    partnerNumber,
    setPartnerNumber,
    steuer,
    setSteuer,
    darlehen,
    setDarlehen,
    overpaymentId,
    setOverpaymentId,
    kategorie,
    setKategorie,
    /** Vorschlag einer eigenen Buchungsregel, der die Kategorie vorbelegt hat (#4497) */
    regelId: direct?.regel?.id,
    amount,
    setAmount,
    note,
    setNote,
    parsedAmount,
    signedAmount,
    selectedCandidate,
    direktkonto: { accounts: kategorieOptionen.ownAccounts ?? [], art: directKind, amount: tx.amount, rechtsform, id: direktkontoId },
    setDirektkontoId,
    kosten,
    kostenZumBuchen: sichtbareKostenwahl(kosten.wert, kosten.vorgabe),
  };
}

export type Wahl = ReturnType<typeof useWahl>;

function fehler(wahl: Wahl, candidates: Detail["candidates"], buchungstag: string) {
  const { parsedAmount, signedAmount, mode, selectedCandidate, directKind, steuer, kategorie } = wahl;
  return {
    amount:
      parsedAmount === null
        ? amountError("den Betrag", 12_050)
        : parsedAmount === 0
          ? "Der Betrag darf nicht 0 sein."
          : mode === "direct" && directKind === "kategorie" && kategorie.kategorie === "steuerfrei" && (signedAmount ?? 0) < 0
            ? "Wähle für diese Kategorie einen Zahlungseingang."
            : null,
    candidate:
      mode !== "other" || selectedCandidate
        ? null
        : candidates.length > 0
          ? "Wähle eine Rechnung, einen Beleg oder eine Voranmeldung."
          : "Hier gibt es nichts zuzuordnen; buche den Umsatz direkt oder teile ihn auf.",
    jahr: mode === "direct" && directKind === "steuer" && !steuerangabe(steuer) ? BEZUGSJAHR_FEHLER : null,
    ...steuerfreieKategorieFehler(mode === "direct" && directKind === "kategorie" ? kategorie : undefined, signedAmount, buchungstag),
  };
}

type Aufrufe = ReturnType<typeof useZuordnungsAufrufe>;

type RestBuchung = Parameters<Aufrufe["restFn"]>[0]["data"];

/** Zahlung zuordnen und den Rest ausbuchen, mit dem offenen Betrag des Umsatzes und dem Rest, wie sie dastehen */
function mitRest(tx: Detail["transaction"], { restFn }: Aufrufe, angaben: Omit<RestBuchung, "transactionId" | "offen">) {
  return () => restFn({ data: { transactionId: tx.id, offen: tx.open, ...angaben } });
}
/** Enter ordnet zu, solange der Fokus nicht in einem Eingabefeld liegt. Aufgerufen, wo der Knopf steht (`Knoepfe`): ohne ihn kein Kürzel */
export function useEnterOrdnetZu(primaryButton: RefObject<HTMLButtonElement | null>) {
  useTastenkuerzel(BANK_ZUORDNEN_GRUPPE, {
    zuordnen: (event) => {
      // Auf einem Knopf oder Link löst Enter ihn aus. Auf einer Meldung steht der Fokus nach dem letzten Vorschlag der Liste
      // (#1631); im Panel steht dann ein anderer Umsatz
      if (!primaryButton.current || (event.target as HTMLElement).closest("button, a, .banner[tabindex]")) return false;
      // Gehalten kommt Enter noch vom Bestätigen in der Liste (#1631)
      if (!event.repeat) primaryButton.current.click();
    },
  });
}

/** Zwei Zahlteile brauchen je ihren eigenen Bezug. Weder Betrag noch Auswahl aus dem Hauptknopf übernehmen. */
function useRestQuellen(detail: Detail, payment: number, rest: number) {
  const [paymentChoice, setPaymentChoice] = useState<string>();
  const [restChoice, setRestChoice] = useState<string>();
  const sources = detail.reassignment;
  const validation = useSubmitCheck({
    payment: reassignmentError(sources, payment, paymentChoice),
    rest: reassignmentError(sources, rest, restChoice),
  });
  function auswahl() {
    if (!validation.check()) return null;
    return {
      reassignsId: reassignmentId(paymentChoice, sources, payment),
      restReassignsId: reassignmentId(restChoice, sources, rest),
    };
  }
  return {
    form: validation.form,
    payment: { amount: payment, value: paymentChoice, error: validation.error("payment"), onChange: setPaymentChoice },
    rest: { amount: rest, value: restChoice, error: validation.error("rest"), onChange: setRestChoice },
    auswahl,
  };
}

/** Ausbuchen dessen, was nach der Zuordnung an den Posten übrig bliebe */
function useRestBuchungen(
  wahl: Wahl,
  ueberzahlungAngeboten: boolean,
  detail: Detail,
  aufrufe: Aufrufe,
  run: (work: () => Promise<unknown>) => unknown,
  reassignsId?: string | null,
  partnerNumber?: number,
) {
  const tx = detail.transaction;
  // Posten, der gerade zugeordnet würde; ist er höher als der Umsatz, bietet sich „Rest als Gebühr“ an
  const target = wahl.mode === "best" && wahl.best ? wahl.best.item : wahl.mode === "other" ? wahl.selectedCandidate : undefined;
  const angebot = restAngebot(target, tx, { ueberzahlung: ueberzahlungAngeboten });
  const open = target?.open ?? 0;
  const splitFx = angebot.exchangeDifference !== 0 && Math.abs(tx.open) > Math.abs(open);
  const quellen = useRestQuellen(detail, open, splitFx ? angebot.exchangeDifference : angebot.feeRest || angebot.ueberzahlung);
  function bookRest(kind: RestArt | "kursdifferenz") {
    if (!target) return;
    const refs = kind === "kursdifferenz" && splitFx ? quellen.auswahl() : { reassignsId };
    if (!refs) return;
    const t = target.type === "invoice" ? { kind: "invoice" as const, invoiceId: target.id } : { kind: "document" as const, documentId: target.id };
    return run(mitRest(tx, aufrufe, { target: t, rest: kind, restBetrag: open - tx.open, ...refs, partnerNumber }));
  }
  /** Posten voll zuordnen, den Rest als Gebühr bzw. als Überzahlung des Kunden (#2333); als Aufteilung, aufgehoben wird beides */
  function bookRestAs(kind: "gebuehren" | "ueberzahlung") {
    const restBetrag = kind === "gebuehren" ? angebot.feeRest : angebot.ueberzahlung;
    if (!target || restBetrag === 0) return;
    const refs = quellen.auswahl();
    if (!refs) return;
    const first = itemTarget(target.type, target.id, target.open);
    return run(() =>
      aufrufe.splitFn({
        data: {
          transactionId: tx.id,
          parts: [
            { ...first, reassignsId: refs.reassignsId },
            { kind, amount: restBetrag, reassignsId: refs.restReassignsId },
          ],
        },
      }),
    );
  }
  // Rechnung mit Korrekturen und Skonto auf den geminderten Betrag (#1398), wenn nicht schon der Hauptknopf das bucht
  function bookKorrekturSkonto() {
    if (target?.type !== "invoice" || !angebot.korrektur) return;
    const work = korrekturBuchung(tx, target, angebot.korrektur, aufrufe, reassignsId, partnerNumber);
    return run(work);
  }
  return { target, angebot, quellen, bookRest, bookRestAs, bookKorrekturSkonto };
}

/**
 * Buchung „Rechnung minus Korrektur“ (#1398): als Aufteilung Rechnung über ihren offenen Betrag und jede Korrektur über
 * ihren; bleibt ein Skonto auf den geminderten Betrag, bucht der Server Aufteilung und Skonto zusammen
 */
function korrekturBuchung(
  tx: Detail["transaction"],
  rechnung: { id: string; open: number },
  zahlung: ZahlungMitKorrektur,
  aufrufe: Aufrufe,
  reassignsId?: string | null,
  partnerNumber?: number,
) {
  if (zahlung.skonto !== 0) {
    const korrekturen = zahlung.corrections.map((k) => k.id);
    const target = { kind: "invoice" as const, invoiceId: rechnung.id };
    return mitRest(tx, aufrufe, { target, rest: "skonto", restBetrag: zahlung.skonto, korrekturen, reassignsId, partnerNumber });
  }
  const parts = [rechnung, ...zahlung.corrections].map((p) => ({ kind: "invoice" as const, invoiceId: p.id, amount: p.open, partnerNumber }));
  return () => aufrufe.splitFn({ data: { transactionId: tx.id, parts } });
}

/** Gebühr derselben Bewegung, wenn der Umsatz eine Zahlung mit abgezogener Gebühr ist */
export type Gebuehr = Data["transactions"][number] | null;

/** Was der beste Treffer außer der Rechnung selbst bucht, wenn die Zahlung den ganzen Umsatz ausmacht: Korrekturen und Skonto */
function abzugDesTreffers({ best, mode, signedAmount }: ReturnType<typeof useWahl>, tx: Detail["transaction"], normaleZuordnung: boolean) {
  if (mode !== "best" || best?.item.type !== "invoice" || signedAmount !== tx.open) return { korrekturTreffer: undefined, skontoRest: 0 };
  const korrektur = passendeKorrektur(best.item, tx);
  // „Rechnung minus Korrektur“ über den ganzen Umsatz (#1398): Zuordnen bucht die Aufteilung mit den Korrekturen
  const korrekturTreffer = normaleZuordnung ? korrektur : undefined;
  // Zahlung in der Skontofrist um genau das Skonto gekürzt: zuordnen und den Rest gleich als gewährtes Skonto ausbuchen.
  // Mit Korrekturen ist es nur das Skonto auf den geminderten Betrag, nie der Rest samt Korrektur (#1398)
  const skontoRest = korrekturTreffer ? korrekturTreffer.skonto : korrektur ? 0 : (best.skonto ?? 0);
  return { korrekturTreffer, skontoRest };
}

/** `laedt`: Die Details gehören noch zum vorigen Umsatz oder können veraltet sein; bis die neuen da sind, ist alles gesperrt */
export function useZuordnung(detail: Detail, optionen: Optionen, nextOpenId: string | undefined, gebuehr: Gebuehr, laedt: boolean) {
  const tx = detail.transaction;
  const aufrufe = useZuordnungsAufrufe();
  const ausfuehren = useAusfuehren(detail, nextOpenId);
  // Eine GmbH oder UG hat kein Privat; dieselbe Zuordnung geht dort auf das Gesellschafter-Verrechnungskonto
  const { rechtsform } = bankRoute.useRouteContext();
  const gesellschaft = isKapitalgesellschaft(rechtsform);
  // Monate mit abgegebener Voranmeldung: sie entscheiden über die Vorbelegung des Aufhebungstags (#782)
  const { gemeldeteMonate, gbrPartners } = bankRoute.useLoaderData();
  const wahl = useWahl(detail, optionen, rechtsform);
  const [reassignment, setReassignment] = useState<string>();
  const [reversing, setReversing] = useState<AufzuhebendeZuordnung | null>(null);
  const primaryButton = useRef<HTMLButtonElement>(null);
  const { best, mode, signedAmount } = wahl;
  const partnerWahl = gbrPartners && (detail.privatKonto || (mode === "direct" && wahl.directKind === "privat")) ? gbrPartners : null;
  const partnerNumber = partnerWahl ? wahl.partnerNumber : undefined;
  const {
    form: panel,
    error,
    check,
  } = useSubmitCheck({
    ...fehler(wahl, detail.candidates, tx.bookingDate),
    partnerNumber: partnerWahl && !partnerNumber ? "Wähle einen Gesellschafter." : null,
    reassignment: reassignmentError(detail.reassignment, signedAmount, reassignment),
  });
  const reassignsId = signedAmount === null ? undefined : reassignmentId(reassignment, detail.reassignment, signedAmount);
  const normaleZuordnung = detail.reassignment.length === 0;
  const { korrekturTreffer, skontoRest } = abzugDesTreffers(wahl, tx, normaleZuordnung);
  const rest = useRestBuchungen(wahl, optionen.ueberzahlungOptionen.angeboten, detail, aufrufe, ausfuehren.run, reassignsId, partnerNumber);
  // Zahlung mit der Gebühr ihrer Bewegung: ganze Zahlung auf eine Rechnung oder einen Beleg, die Gebühr gleich mit
  // Beim Treffer mit Korrektur bucht Zuordnen die Aufteilung; eine Gebühr der Bewegung käme dort nicht mit (#1398)
  const gebuehrWahl = useGebuehrWahl(
    normaleZuordnung && !korrekturTreffer && gebuehrMoeglich({ gebuehr, tx, skontoRest, posten: rest.target?.type, signedAmount }),
  );
  // Beim Wechsel zu „Aufteilen“ festgehalten: dort ist der Modus „split“ und target wäre leer
  const [splitInitial, setSplitInitial] = useState<typeof rest.target>(undefined);
  // Zahlung „Rechnung minus Korrektur“: die weiteren Zeilen der Aufteilung sind die Korrekturen (#1398)
  const [splitKorrekturen, setSplitKorrekturen] = useState<readonly Korrektur[]>([]);

  function submitAllocation() {
    if (!check() || signedAmount === null) return;
    if (korrekturTreffer && best) return ausfuehren.runAndAdvance(korrekturBuchung(tx, best.item, korrekturTreffer, aufrufe, reassignsId, partnerNumber), true);
    if (skontoRest !== 0 && best) {
      const target = { kind: "invoice" as const, invoiceId: best.item.id };
      return ausfuehren.runAndAdvance(mitRest(tx, aufrufe, { target, rest: "skonto", restBetrag: skontoRest, reassignsId, partnerNumber }), true);
    }
    const paar = gebuehrWahl.mitbuchen && rest.target ? gebuehrPaar(rest.target.type, rest.target.id, signedAmount, gebuehrWahl.beleg) : null;
    if (paar) return ausfuehren.runAndAdvance(() => aufrufe.paymentFeeFn({ data: { transactionId: tx.id, ...paar } }), true);
    const work = zuordnung(wahl, tx, signedAmount, aufrufe, reassignsId, partnerNumber);
    if (work) return ausfuehren.runAndAdvance(work, signedAmount === tx.open);
  }

  return {
    detail,
    tx,
    optionen,
    aufrufe,
    ...ausfuehren,
    busy: ausfuehren.busy || laedt,
    rechtsform,
    gesellschaft,
    gemeldeteMonate,
    gbrPartners,
    partnerWahl,
    wahl,
    reassignment,
    setReassignment,
    reversing,
    setReversing,
    primaryButton,
    panel,
    error,
    skontoRest,
    korrekturTreffer,
    gebuehr,
    gebuehrWahl,
    rest,
    splitInitial,
    setSplitInitial,
    splitKorrekturen,
    setSplitKorrekturen,
    submitAllocation,
  };
}

export type Zuordnung = ReturnType<typeof useZuordnung>;
