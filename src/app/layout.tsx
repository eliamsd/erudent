import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";

const archivo = localFont({
  src: [
    { path: "../../node_modules/@fontsource/archivo/files/archivo-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "../../node_modules/@fontsource/archivo/files/archivo-latin-600-normal.woff2", weight: "600", style: "normal" },
    { path: "../../node_modules/@fontsource/archivo/files/archivo-latin-700-normal.woff2", weight: "700", style: "normal" },
    { path: "../../node_modules/@fontsource/archivo/files/archivo-latin-800-normal.woff2", weight: "800", style: "normal" },
  ],
  variable: "--font-archivo",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Erudent",
  description: "Ranked 1v1 math duels. Climb from Novice to Erudite.",
};

// Black is the default. The server renders data-theme="dark", which tokens.css groups with black.
// Before first paint: use the theme saved in Settings (legacy "dark" → black, "light" → paper).
// With no saved theme, an unknown one or blocked storage, follow the device: paper if it asks for light, else black.
// Then keep it in sync: when the device switches light/dark ("Device" choice) or another tab changes the setting.
// The key and ids match THEME_KEY and normalizeTheme in src/lib/preferences.ts.
const themeScript = `try{var k="erudent-theme",d=document.documentElement,m=matchMedia("(prefers-color-scheme: light)"),ids=["black","slate","moss","clay","plum","paper"],a=function(){var t=null;try{t=localStorage.getItem(k)}catch(e){}if(t==="dark")t="black";else if(t==="light")t="paper";d.dataset.theme=ids.indexOf(t)>=0?t:m.matches?"paper":"black"};a();m.addEventListener("change",a);addEventListener("storage",function(e){if(e.key===k||e.key===null)a()})}catch(e){}`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" data-theme="dark" className={archivo.variable} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="antialiased">{children}</body>
    </html>
  );
}
