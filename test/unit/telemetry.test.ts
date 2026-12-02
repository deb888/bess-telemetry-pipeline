import { describe, expect, it } from 'vitest';
import {
  normalizeTelemetry,
  parseTelemetryPayload,
  TelemetryValidationError,
  type TelemetryPayload,
} from '../../src/domain/telemetry.js';

const NOW = Date.now();

const payload = (overrides: Partial<TelemetryPayload> = {}): TelemetryPayload => ({
  schema: 'bess.telemetry.v1',
  plantId: 'north-plant',
  deviceId: 'rack-01',
  timestampMs: NOW,
  sequence: 1,
  points: [
    { property: 'soc', value: 72.4 },
    { property: 'temperature_c', value: 31 },
  ],
  ...overrides,
});

describe('telemetry validation', () => {
  it('parses a valid payload', () => {
    expect(parseTelemetryPayload(payload()).points).toHaveLength(2);
  });

  it('rejects unknown schema and bad property names', () => {
    expect(() => parseTelemetryPayload({ ...payload(), schema: 'v2' })).toThrow(
      TelemetryValidationError,
    );
    expect(() =>
      parseTelemetryPayload({
        ...payload(),
        points: [{ property: 'bad name', value: 1 }],
      }),
    ).toThrow(TelemetryValidationError);
  });

  it('normalizes asset ids and preserves sequence', () => {
    const points = normalizeTelemetry(payload(), { nowMs: NOW });
    expect(points[0]).toMatchObject({
      assetId: 'north-plant/rack-01',
      propertyId: 'soc',
      quality: 'GOOD',
      sequence: 1,
    });
  });

  it('flags physically implausible values as BAD', () => {
    const points = normalizeTelemetry(
      payload({ points: [{ property: 'soc', value: 150 }] }),
      { nowMs: NOW },
    );
    expect(points[0]?.quality).toBe('BAD');
  });

  it('rejects future and stale timestamps', () => {
    expect(() => normalizeTelemetry(payload({ timestampMs: NOW + 600_000 }), { nowMs: NOW })).toThrow(
      /future/,
    );
    expect(() =>
      normalizeTelemetry(payload({ timestampMs: NOW - 86_400_001 }), { nowMs: NOW }),
    ).toThrow(/old/);
  });

  it('skips points with out-of-bounds timestamps', () => {
    const points = normalizeTelemetry(
      payload({
        points: [
          { property: 'soc', value: 50, ts: 1 },
          { property: 'soh', value: 90 },
        ],
      }),
      { nowMs: NOW },
    );
    expect(points).toHaveLength(1);
    expect(points[0]?.propertyId).toBe('soh');
  });
});
