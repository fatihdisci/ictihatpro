import "@fontsource-variable/inter/wght.css";
import "@fontsource-variable/newsreader/standard.css";
import "@fontsource-variable/newsreader/standard-italic.css";
import "@fontsource-variable/jetbrains-mono/wght.css";
import "./globals.css";
import Script from "next/script";
import type { Metadata, Viewport } from "next";
import { Providers } from "./_components/Providers";

export const metadata: Metadata = {
  title: "İçtihat Asistanı",
  description: "Kişisel Türk hukuk araştırma aracı.",
  robots: { index: false, follow: false, nocache: true },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // Mobilde klavye açıldığında düzen küçülsün ki sabit composer klavyenin
  // altında kalmasın.
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f5f3ee" },
    { media: "(prefers-color-scheme: dark)", color: "#0e100f" },
  ],
};

// İlk boyamadan önce çalışır (beforeInteractive) ki kayıtlı/tercih edilen tema
// hidrasyondan önce uygulansın ve açık→koyu geçiş yanıp sönmesi oluşmasın.
const THEME_INIT = `(function(){try{var t=localStorage.getItem("ictihat-theme");if(t!=="light"&&t!=="dark"){t=window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";}document.documentElement.setAttribute("data-theme",t);}catch(e){}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="tr" suppressHydrationWarning>
      <body>
        <Script id="theme-init" strategy="beforeInteractive">{THEME_INIT}</Script>
        <a href="#main-content" className="skip-link">İçeriğe atla</a>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
