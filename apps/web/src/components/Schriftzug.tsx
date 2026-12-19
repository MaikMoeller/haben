import type { ReactNode } from "react";
import { marke, produktname } from "../lib/produktname.ts";
import { NavMarkSymbol } from "./NavMarkSymbol.tsx";
import type { NavMark } from "../lib/navigation.ts";

export function eigeneNavMarke() {
  const { produktname, symbol, dunkel } = marke();
  return Boolean(produktname || symbol || dunkel);
}

/** Die Navigation bleibt auch im hellen Modus dunkel. Auf dem Handy steht der Name neben dem kompakten Symbol. */
export function NavZeichen({ firma }: { firma: NavMark }) {
  if (firma || !eigeneNavMarke()) return <NavMarkSymbol mark={firma} />;
  const { produktname, symbol } = marke();
  return symbol ? (
    <img className="produkt-symbol" src={symbol} alt="" width={40} height={40} />
  ) : (
    <span className="produkt-symbol brand-mark" aria-hidden="true">
      {Array.from(produktname ?? "H")[0]}
    </span>
  );
}

/** Der Firmenname steht in der Navigation unter dem Produktnamen. */
export function NavSchriftzug({ children }: { children?: ReactNode }) {
  const { dunkel } = marke();
  const name = produktname();
  return (
    <span className="brand-text">
      {dunkel && <img className="nav-schriftzug" alt={name} src={dunkel} />}
      <span className="produktname">{name}</span>
      {children}
    </span>
  );
}

export function Zugangsmarke({ children }: { children: string }) {
  const { produktname, hell, dunkel, symbol } = marke();
  if (!(produktname || hell || dunkel || symbol))
    return (
      <>
        <span className="brand-mark">H</span>
        {children}
      </>
    );
  return (
    <>
      <span className="zeichen-hell">{hell ? <img src={hell} alt={children} /> : children}</span>
      <span className="zeichen-dunkel">{dunkel ? <img src={dunkel} alt={children} /> : children}</span>
    </>
  );
}
