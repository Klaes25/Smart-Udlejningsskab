import { Boxes } from "lucide-react";
import Link from "next/link";

export function Brand() {
  return <Link href="/" className="brand"><span className="brand-mark"><Boxes size={21} aria-hidden="true" /></span><span>Smart Udlejningsskab</span></Link>;
}
