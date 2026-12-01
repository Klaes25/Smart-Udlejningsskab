import { androidAssetStatements } from "../../../lib/android-app-links";

export const dynamic = "force-dynamic";

export function GET() {
  const { ANDROID_PACKAGE_NAME, ANDROID_CERT_SHA256 } = process.env;
  const statements = androidAssetStatements({ ANDROID_PACKAGE_NAME, ANDROID_CERT_SHA256 });
  if (!statements) return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  return Response.json(statements);
}
