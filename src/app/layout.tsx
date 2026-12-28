import type { Metadata, Viewport } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { Header } from "./header";
import { THEME_COLOR, THEME_SCRIPT } from "@/lib/theme";
import "./globals.css";

// Render serves only the dev site (README "Dev site"): its tab says so, and search engines skip it.
const devSite = Boolean(process.env.RENDER);
const siteName = devSite ? "Film Room dev" : "Film Room";

export const metadata: Metadata = {
  title: { default: siteName, template: `%s - ${siteName}` },
  robots: devSite ? { index: false } : undefined,
  description: "Ultimate frisbee film review: tag plays by voice, then watch each player's clips.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: THEME_COLOR.light },
    { media: "(prefers-color-scheme: dark)", color: THEME_COLOR.dark },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The script sets `data-theme` before React hydrates, so that attribute differs from the server render.
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="antialiased lg:has-data-bay:flex lg:has-data-bay:h-dvh lg:has-data-bay:flex-col">
        <Header />
        {/* `data-bay` (the review and player pages): a full-window layout whose columns scroll, not the page. */}
        <main className="mx-auto w-full max-w-7xl px-4 pb-24 pt-4 sm:px-6 sm:pt-6 lg:has-data-bay:min-h-0 lg:has-data-bay:max-w-none lg:has-data-bay:flex-1 lg:has-data-bay:p-0">{children}</main>
      </body>
    </html>
  );
}
