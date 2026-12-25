import { marke } from "../lib/produktname.ts";
import { tabTitel } from "../lib/tab-titel.ts";
import { HeadContent, Outlet, Scripts, createRootRoute, useRouter } from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";
import { syncThemeColor, THEME_SCRIPT } from "../lib/theme.ts";
import { NAV_SCRIPT } from "../lib/nav-rail.ts";
import pdfViewerStyles from "@speicherstadt/pdf/viewer.css?url";
import firmaStile from "../styles/firma-wechseln.css?url";
import markenStile from "../styles/marke.css?url";
import styles from "../styles.css?url";

export const Route = createRootRoute({
  head: () => {
    const { symbol, icon, maskierbar, css } = marke();
    return {
      meta: [
        { charSet: "utf-8" },
        { name: "viewport", content: "width=device-width, initial-scale=1" },
        // Navigation von Wald hell; im Browser setzt syncThemeColor die Farbe der gewählten Navigation
        { name: "theme-color", content: "#16211C" },
        // Eine Instanz gehört nicht in Suchmaschinen (zusammen mit X-Robots-Tag, security-headers.ts)
        { name: "robots", content: "noindex" },
        { title: tabTitel() },
      ],
      links: [
        { rel: "icon", href: symbol ?? "/favicon.svg", type: "image/svg+xml" },
        { rel: "manifest", href: "/manifest.webmanifest" },
        { rel: "apple-touch-icon", href: icon ?? maskierbar ?? "/apple-touch-icon.png" },
        // Der Viewer der Belegansicht (#2155) vor den eigenen Regeln: styles.css färbt ihn ein
        { rel: "stylesheet", href: pdfViewerStyles },
        { rel: "stylesheet", href: styles },
        // Nach styles.css, damit das Suchfeld der Firmen vor `.field input` gilt; das CSS des Betreibers bleibt das letzte
        { rel: "stylesheet", href: firmaStile },
        { rel: "stylesheet", href: markenStile },
        ...(css ? [{ rel: "stylesheet", href: css }] : []),
      ],
    };
  },
  component: () => (
    <Document>
      <Outlet />
    </Document>
  ),
});

function Document({ children }: { children: ReactNode }) {
  const nonce = useRouter().options.ssr?.nonce;
  const produkt = marke();
  // Service Worker fürs Installieren und für Teil-Uploads aus dem Teilen-Menü; data-bereit zeigt den E2E-Tests die Hydrierung
  useEffect(() => {
    document.documentElement.dataset.bereit = "1";
    if ("serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js").catch(() => {});
  }, []);
  useEffect(syncThemeColor, []);
  return (
    // data-theme und data-mode setzt das Skript vor dem Hydrieren; der Server kennt die Wahl nicht
    <html lang="de" data-basis={produkt.theme} data-vorgabe={produkt.modus} data-marke={JSON.stringify(produkt)} suppressHydrationWarning>
      <head>
        {/* Theme und Seitenleisten-Breite vor dem ersten Zeichnen setzen, sonst blitzt oder springt die Oberfläche */}
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: feste Skripte aus dem Quelltext, keine Eingaben */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_SCRIPT + NAV_SCRIPT }} />
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
