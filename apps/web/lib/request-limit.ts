/** Proceslokal grænse for allerede godkendte identiteter. Ingress kan begrænse før godkendelse. */
export function perMinute(max: number) {
  let minute = -1;
  const counts = new Map<string, number>();
  return (key: string, now = Date.now()) => {
    const current = Math.floor(now / 60_000);
    if (minute !== current) {
      counts.clear();
      minute = current;
    }
    const count = counts.get(key) ?? 0;
    if (count >= max || (!count && counts.size >= 4096)) return false;
    counts.set(key, count + 1);
    return true;
  };
}
