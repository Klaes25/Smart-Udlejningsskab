"use client";

import { LogOut } from "lucide-react";
import type { FormEvent } from "react";
import { useState } from "react";

export function LoginForm() {
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setError("");
    setPending(true);
    try {
      const response = await fetch("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: String(data.get("email")).trim().toLowerCase(), password: data.get("password") }),
      });
      if (response.ok) {
        window.location.replace("/login");
        return;
      }
      setError(response.status === 429 ? "For mange forsøg. Vent et minut og prøv igen."
        : response.status >= 500 ? "Login er midlertidigt utilgængeligt."
        : "E-mail eller adgangskode kunne ikke bekræftes.");
    } catch {
      setError("Login er midlertidigt utilgængeligt.");
    } finally {
      setPending(false);
    }
  }

  return <form className="form-stack" onSubmit={submit} method="post">
    <label>E-mail<input name="email" type="email" autoComplete="username" maxLength={254} required /></label>
    <label>Adgangskode<input name="password" type="password" autoComplete="current-password" maxLength={128} required /></label>
    {error && <p className="form-error" role="alert">{error}</p>}
    <button className="button primary-button w-full justify-center" disabled={pending}>{pending ? "Logger ind…" : "Log ind"}</button>
  </form>;
}

export function LogoutButton() {
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(false);
  async function signOut() {
    setPending(true);
    setError(false);
    try {
      const response = await fetch("/api/auth/sign-out", { method: "POST" });
      if (response.ok) { window.location.replace("/login"); return; }
      setError(true);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  return <div>
    <button className="button signout-button" type="button" disabled={pending} onClick={signOut}><LogOut size={17} aria-hidden="true" /> Log ud</button>
    {error && <p className="mt-2 text-sm" role="alert">Kunne ikke logge ud. Prøv igen.</p>}
  </div>;
}
