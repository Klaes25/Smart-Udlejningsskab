export const privateRfidHeaders = { "Cache-Control": "private, no-store" };

export function rfidResponse(status: number, body?: object) {
  const headers = new Headers(privateRfidHeaders);
  if (status === 401) headers.set("WWW-Authenticate", 'Bearer realm="rfid-station"');
  return body ? Response.json(body, { status, headers }) : new Response(null, { status, headers });
}
