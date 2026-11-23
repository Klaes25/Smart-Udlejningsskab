import type { Metadata } from "next";
import "./globals.css";
import { connection } from "next/server";

export const metadata: Metadata = {
  title: { default: "Smart Udlejningsskab", template: "%s · Smart Udlejningsskab" },
  description: "Udstyr og udlån på Zealand.",
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  await connection();
  return <html lang="da"><body>
    <a className="skip-link" href="#indhold">Gå til indhold</a>
    {children}
  </body></html>;
}
