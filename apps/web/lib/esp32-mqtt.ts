import { z } from "zod";
import { humidity, temperature } from "./climate.ts";

// SmartLocker_V3 bruger disse felter i alle MQTT-beskeder.
const header = z.looseObject({
  schema: z.literal(3),
  locker_id: z.string().regex(/^[a-z0-9_]{1,32}$/),
  boot_id: z.string().regex(/^[0-9a-f]{32}$/),
});

export const esp32Telemetry = {
  status: header.extend({ online: z.boolean() }),
  state: header.extend({ door_known: z.boolean(), door_closed: z.boolean() }),
  climate: header.strict().extend({
    temp_c: temperature, humidity_pct: humidity,
    sample_uptime_ms: z.uint32().optional(),
    sample_unix_s: z.int().min(1704067200).max(4102444800).optional(),
  }),
};
