"use client";

import { ClipboardList, History, LayoutDashboard, Package, Users } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

const menu = [
  { href: "/admin", text: "Overblik", icon: LayoutDashboard },
  { href: "/admin/udstyr", text: "Udstyr", icon: Package },
  { href: "/admin/udlaan", text: "Udlån", icon: ClipboardList },
  { href: "/admin/brugere", text: "Brugere", icon: Users },
  { href: "/admin/haendelser", text: "Hændelseslog", icon: History },
];

export function AdminNav() {
  const pathname = usePathname();
  return <nav aria-label="Administration" className="side-nav">
    {menu.map(({ href, text, icon: Icon }) => {
      const active = pathname === href || (href !== "/admin" && pathname.startsWith(href + "/"));
      return <Link key={href} href={href} aria-current={active ? "page" : undefined}>
        <Icon size={19} aria-hidden="true" />{text}
      </Link>;
    })}
  </nav>;
}
