import { z } from 'zod';

export type TelemetryQuality = 'GOOD' | 'BAD';

export interface TelemetryPoint {
  assetId: string;
  propertyId: string;
  value: number;
  timestampMs: number;
  quality: TelemetryQuality;
  sequence: number;
}

export const rawPointSchema = z.object({
  property: z.string().min(1).max(64).regex(/^[a-zA-Z][a-zA-Z0-9_]*$/),
  value: z.number().finite(),
  quality: z.enum(['GOOD', 'BAD']).optional(),
  unit: z.string().max(16).optional(),
  ts: z.number().int().positive().optional(),
  sequence: z.number().int().nonnegative().optional(),
});

export const telemetryPayloadSchema = z.object({
  schema: z.literal('bess.telemetry.v1'),
  plantId: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/),
  deviceId: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/),
  timestampMs: z.number().int().positive(),
  sequence: z.number().int().nonnegative(),
  points: z.array(rawPointSchema).min(1).max(256),
});

export type TelemetryPayload = z.infer<typeof telemetryPayloadSchema>;

export class TelemetryValidationError extends Error {
  constructor(message: string, public readonly details?: z.ZodIssue[]) {
    super(message);
    this.name = 'TelemetryValidationError';
  }
}

export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
export const MAX_PAYLOAD_AGE_MS = 24 * 60 * 60 * 1000;

export function parseTelemetryPayload(raw: unknown): TelemetryPayload {
  const parsed = telemetryPayloadSchema.safeParse(raw);
  if (!parsed.success) {
    throw new TelemetryValidationError(
      `Invalid telemetry payload: ${parsed.error.issues.map((i) => i.path.join('.') || '<root>').join(', ')}`,
      parsed.error.issues,
    );
  }
  return parsed.data;
}

const PLAUSIBLE_RANGES: Record<string, { min: number; max: number }> = {
  soc: { min: 0, max: 100 },
  soh: { min: 0, max: 100 },
  voltage: { min: 0, max: 1500 },
  current: { min: -3000, max: 3000 },
  temperature_c: { min: -40, max: 90 },
  active_power_mw: { min: -100, max: 100 },
  reactive_power_mvar: { min: -100, max: 100 },
  frequency_hz: { min: 45, max: 55 },
  cycle_count: { min: 0, max: 100_000 },
};

export function assessQuality(property: string, value: number): TelemetryQuality {
  const range = PLAUSIBLE_RANGES[property];
  if (!range) return 'GOOD';
  return value >= range.min && value <= range.max ? 'GOOD' : 'BAD';
}

export interface NormalizeOptions {
  nowMs?: number;
  onInvalidPoint?: (reason: string, property: string) => void;
}

export function normalizeTelemetry(
  payload: TelemetryPayload,
  options: NormalizeOptions = {},
): TelemetryPoint[] {
  const now = options.nowMs ?? Date.now();
  const skew = payload.timestampMs - now;

  if (skew > MAX_CLOCK_SKEW_MS) {
    throw new TelemetryValidationError(
      `Payload timestamp is ${Math.round(skew / 1000)}s in the future (max allowed: ${MAX_CLOCK_SKEW_MS / 1000}s)`,
    );
  }
  if (-skew > MAX_PAYLOAD_AGE_MS) {
    throw new TelemetryValidationError(
      `Payload is ${Math.round(-skew / 3_600_000)}h old (max allowed: ${MAX_PAYLOAD_AGE_MS / 3_600_000}h)`,
    );
  }

  const points: TelemetryPoint[] = [];
  for (const point of payload.points) {
    const timestampMs = point.ts ?? payload.timestampMs;
    const pointSkew = timestampMs - now;
    if (pointSkew > MAX_CLOCK_SKEW_MS || -pointSkew > MAX_PAYLOAD_AGE_MS) {
      options.onInvalidPoint?.('timestamp_out_of_bounds', point.property);
      continue;
    }

    const requestedQuality = point.quality ?? 'GOOD';
    const quality =
      requestedQuality === 'BAD' ? 'BAD' : assessQuality(point.property, point.value);
    points.push({
      assetId: `${payload.plantId}/${payload.deviceId}`,
      propertyId: point.property,
      value: point.value,
      timestampMs,
      quality,
      sequence: point.sequence ?? payload.sequence,
    });
  }
  return points;
}
