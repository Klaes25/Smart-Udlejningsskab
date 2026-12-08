import { z } from "zod";
import { climateLimits, humidity, temperature } from "./climate";

const status = z.object({
  label: z.string(), detail: z.string(), tone: z.enum(["neutral", "green", "amber", "red"]),
});
const level = z.enum(["normal", "warning", "critical"]);
const metric = (value: typeof temperature) => z.object({ value, label: z.string(), level });
export const monitoringResponse = z.array(z.object({
  id: z.uuid(), name: z.string(), description: z.string(), status: z.enum(["unknown", "in_service", "out_of_service"]),
  lastContact: z.iso.datetime().nullable(), lastObservation: z.iso.datetime().nullable(),
  hardware: z.object({ door: status, lock: status, lockControl: status, esp32: status, pi: status }),
  climate: z.object({
    at: z.iso.datetime(), stale: z.boolean(), temperature: metric(temperature), humidity: metric(humidity),
  }).nullable(),
  limits: climateLimits,
}));

const stats = z.object({ min: z.number(), max: z.number(), avg: z.number() }).nullable();
export const historyResponse = z.object({
  start: z.number(), end: z.number(), bucketMs: z.number().positive(),
  points: z.array(z.object({ at: z.number(), temperature, humidity })).max(337),
  temperature: stats, humidity: stats,
});
