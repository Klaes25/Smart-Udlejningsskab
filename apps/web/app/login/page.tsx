import { redirect } from "next/navigation";
import { LoginForm } from "../../components/auth-controls";
import { Brand } from "../../components/brand";
import { currentActor } from "../../lib/session";

export const metadata = { title: "Log ind" };

export default async function LoginPage() {
  const actor = await currentActor();
  if (actor) redirect(actor.role === "admin" ? "/admin" : "/bruger");
  return <main id="indhold" className="login-page">
    <div className="w-full max-w-md"><Brand />
      <section className="panel login-card"><h1>Log ind</h1>
        <p className="mt-2 mb-6 text-muted">Brug din registrerede konto.</p>
        <LoginForm />
      </section>
    </div>
  </main>;
}
