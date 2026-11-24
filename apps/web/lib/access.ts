export interface Actor {
  id: string;
  role: string;
}

export class AccessDenied extends Error {}

export function authorizeAdmin(actor: Actor | null): Actor {
  if (actor?.role !== "admin") throw new AccessDenied("Administratoradgang kræves");
  return actor;
}

export function acceptOrigin(origin: string | null, baseUrl: string) {
  return origin === new URL(baseUrl).origin;
}
