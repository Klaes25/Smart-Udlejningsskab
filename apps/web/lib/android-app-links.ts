import { z } from "zod";

// Digital Asset Links lader en Android-app (TWA) bevise, at den hører til dette domæne.
// Pakkenavn og certifikatets SHA-256-fingeraftryk er offentlige oplysninger, ikke secrets.
const packageName = z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/).max(150);
const fingerprint = z.string().regex(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);

export type AssetStatement = {
  relation: ["delegate_permission/common.handle_all_urls"];
  target: { namespace: "android_app"; package_name: string; sha256_cert_fingerprints: string[] };
};

/** Returnerer null, hvis Android-appen ikke er konfigureret eller konfigurationen er ugyldig. */
export function androidAssetStatements(env: { ANDROID_PACKAGE_NAME?: string; ANDROID_CERT_SHA256?: string }): AssetStatement[] | null {
  if (!env.ANDROID_PACKAGE_NAME || !env.ANDROID_CERT_SHA256) return null;
  const name = packageName.safeParse(env.ANDROID_PACKAGE_NAME.trim());
  const prints = z.array(fingerprint).min(1).max(5)
    .safeParse(env.ANDROID_CERT_SHA256.split(",").map((value) => value.trim().toUpperCase()));
  if (!name.success || !prints.success) return null;
  return [{
    relation: ["delegate_permission/common.handle_all_urls"],
    target: { namespace: "android_app", package_name: name.data, sha256_cert_fingerprints: prints.data },
  }];
}
