import { Link } from "@tanstack/react-router";
import { eigeneSeiteZiel, type EigeneSeiteNav } from "../lib/navigation.ts";
import { Icon } from "./Icon.tsx";
import { NewTabLink } from "./NewTabLink.tsx";

export function EigeneSeiteLink({ seite, imMenue = false }: { seite: EigeneSeiteNav; imMenue?: boolean }) {
  const ziel = eigeneSeiteZiel(seite);
  const props = imMenue ? { className: "nav-link" } : { style: { fontWeight: 500, overflowWrap: "anywhere" } as const };
  const inhalt = (
    <>
      {imMenue && <Icon name={ziel.icon} />}
      {seite.name}
    </>
  );
  if (ziel.externalTarget === "_blank")
    return (
      <NewTabLink {...props} href={ziel.to}>
        {inhalt}
      </NewTabLink>
    );
  if (ziel.externalTarget === "_self")
    return (
      <a {...props} href={ziel.to} rel="noreferrer">
        {inhalt}
      </a>
    );
  return (
    <Link {...props} to={ziel.to} params={ziel.params}>
      {inhalt}
    </Link>
  );
}
