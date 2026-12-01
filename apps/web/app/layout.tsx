import type { Metadata, Viewport } from "next";
import "./globals.css";
import { connection } from "next/server";

export const metadata: Metadata = {
  title: { default: "Smart Udlejningsskab", template: "%s · Smart Udlejningsskab" },
  description: "Udstyr og udlån på Zealand.",
  applicationName: "Smart Udlejningsskab",
  appleWebApp: { capable: true, title: "Udlejningsskab", statusBarStyle: "default" },
};

export const viewport: Viewport = { themeColor: "#1b5e51" };

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  await connection();
  return <html lang="da"><body>
    <a className="skip-link" href="#indhold">Gå til indhold</a>
    {children}
  </body></html>;
}
