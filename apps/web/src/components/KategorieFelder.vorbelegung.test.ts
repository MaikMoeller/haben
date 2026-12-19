import { direktKategorienFuer } from "@haben/core";
import type { ReactElement, ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { KategorieFelder } from "./KategorieFelder.tsx";

/** Gegenprobe (#2347): Die Wahl der Kategorie belegt den Steuersatz vor. Alle Daten sind erfunden. */

type Knoten = ReactElement<{ children?: unknown; onChoose?: (wert: string) => void }>;

function onChoose(node: unknown): ((wert: string) => void) | undefined {
  if (Array.isArray(node)) return node.map(onChoose).find(Boolean);
  if (!node || typeof node !== "object") return undefined;
  const { props } = node as Knoten;
  if (!props) return undefined;
  if (props.onChoose) return props.onChoose;
  // Field reicht sein Eingabefeld als Funktion
  if (typeof props.children === "function") {
    const feld = (props.children as (c: object) => ReactNode)({ id: "x" }) as Knoten;
    return feld.props.onChoose;
  }
  return onChoose(props.children);
}

describe("KategorieFelder: Vorbelegung", () => {
  it("belegt sonstige betriebliche Erträge mit 19 % vor (#2347)", () => {
    const onChange = vi.fn();
    const tree = KategorieFelder({
      options: { kategorien: direktKategorienFuer(), kleinunternehmer: false },
      value: { kategorie: "sonstiges", steuersatz: 0 },
      amount: 119_00,
      onChange,
    });
    onChoose(tree)!("sonstigeErtraege");
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ kategorie: "sonstigeErtraege", steuersatz: 1900 }));
  });
});
