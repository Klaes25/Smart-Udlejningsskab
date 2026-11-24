import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth } from "./auth";
import { DatabaseUnavailable } from "./data";

export const currentActor = cache(async () => {
  const requestHeaders = await headers();
  if (!requestHeaders.has("cookie")) return null;
  try {
    const result = await getAuth().api.getSession({ headers: requestHeaders });
    return result?.user.active === true ? result.user : null;
  } catch {
    throw new DatabaseUnavailable();
  }
});

export async function adminForPage() {
  const actor = await currentActor();
  if (!actor) redirect("/login");
  if (actor.role !== "admin") redirect("/bruger");
  return actor;
}
