import { z } from "zod";

// SmartLocker_V3 bruger disse felter i alle MQTT-beskeder.
const header = z.looseObject({
  schema: z.literal(3),
  locker_id: z.string().regex(/^[a-z0-9_]{1,32}$/),
  boot_id: z.string().regex(/^[0-9a-f]{32}$/),
});

export const esp32Telemetry = {
  status: header.extend({ online: z.boolean() }),
  state: header.extend({ door_known: z.boolean(), door_closed: z.boolean() }),
  climate: header.extend({ temp_c: z.number().min(-40).max(80), humidity_pct: z.number().min(0).max(100) }),
};
