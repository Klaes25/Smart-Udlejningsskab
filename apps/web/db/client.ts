import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.ts";

export function connectDatabase(url: string) {
  const client = postgres(url, { max: 5, connect_timeout: 3, idle_timeout: 20 });
  return { db: drizzle(client, { schema }), close: () => client.end({ timeout: 2 }) };
}

export type Database = ReturnType<typeof connectDatabase>["db"];
let connection: ReturnType<typeof connectDatabase> | undefined;

export function getDb() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL mangler");
  connection ??= connectDatabase(url);
  return connection.db;
}
