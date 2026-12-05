import { z } from "zod";

export const temperature = z.number().min(-40).max(80);
export const humidity = z.number().min(0).max(100);

export const climateLimits = z.strictObject({
  tempWarning: temperature,
  tempCritical: temperature,
  humidityWarning: humidity,
  humidityCritical: humidity,
}).refine((limits) => limits.tempWarning < limits.tempCritical && limits.humidityWarning < limits.humidityCritical,
  "Grænsen for kritisk tilstand skal være højere end advarselsgrænsen.");

export type ClimateLimits = z.infer<typeof climateLimits>;
export const defaultClimateLimits: ClimateLimits = {
  tempWarning: 30, tempCritical: 40, humidityWarning: 65, humidityCritical: 80,
};

export type AlertLevel = "normal" | "warning" | "critical";
export interface ClimateAlert { temperature: AlertLevel; humidity: AlertLevel }
export const normalClimate: ClimateAlert = { temperature: "normal", humidity: "normal" };
export const alertLabels = { normal: "Normal", warning: "Advarsel", critical: "Kritisk" };
export const climateFreshMs = 120_000;
export const climateRetentionMs = 90 * 86_400_000;

function level(value: number, warning: number, critical: number, hysteresis: number, previous: AlertLevel): AlertLevel {
  if (value > critical || (previous === "critical" && value > critical - hysteresis)) return "critical";
  if (value > warning || (previous !== "normal" && value > warning - hysteresis)) return "warning";
  return "normal";
}

export function evaluateClimate(data: { temp_c: number; humidity_pct: number }, limits: ClimateLimits, previous: ClimateAlert) {
  return {
    temperature: level(data.temp_c, limits.tempWarning, limits.tempCritical, 1, previous.temperature),
    humidity: level(data.humidity_pct, limits.humidityWarning, limits.humidityCritical, 2, previous.humidity),
  };
}

export const periods = {
  hour: { label: "Seneste time", seconds: 3600, bucket: 60 },
  day: { label: "Seneste 24 timer", seconds: 86400, bucket: 300 },
  week: { label: "Seneste 7 dage", seconds: 604800, bucket: 1800 },
} as const;
export type Period = keyof typeof periods;
