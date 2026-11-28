/** Læs en request-krop med en øvre grænse på de faktiske bytes. Null betyder for stor. */
export async function boundedBody(request: Request, limit: number): Promise<Uint8Array | null> {
  if (Number(request.headers.get("content-length")) > limit) return null;
  const bytes = new Uint8Array(limit);
  const reader = request.body?.getReader();
  if (!reader) return bytes.subarray(0, 0);
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return bytes.subarray(0, size);
      if (size + value.length > limit) {
        void reader.cancel().catch(() => {});
        return null;
      }
      bytes.set(value, size);
      size += value.length;
    }
  } finally {
    reader.releaseLock();
  }
}

export function isJsonRequest(request: Request) {
  return request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/json";
}

/** Strikt UTF-8 og JSON. Kaster ved ugyldige bytes eller ugyldig JSON. */
export function parseJson(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}
