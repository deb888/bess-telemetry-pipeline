import { describe, expect, it } from 'vitest';
import type { TelemetryPoint } from '../../src/domain/telemetry.js';
import {
  IdempotencyGuard,
  MemorySeenStore,
} from '../../src/reliability/idempotency.js';

const point = (sequence: number): TelemetryPoint => ({
  assetId: 'north-plant/rack-01',
  propertyId: 'soc',
  value: 70,
  timestampMs: 1_700_000_000_000,
  quality: 'GOOD',
  sequence,
});

describe('IdempotencyGuard', () => {
  it('detects replays of the same asset/property/sequence', async () => {
    const guard = new IdempotencyGuard(new MemorySeenStore());
    expect(await guard.isDuplicate(point(1))).toBe(false);
    expect(await guard.isDuplicate(point(1))).toBe(true);
    expect(await guard.isDuplicate(point(2))).toBe(false);
  });

  it('expires entries after the TTL using an injectable clock', async () => {
    let now = 0;
    const guard = new IdempotencyGuard(new MemorySeenStore(() => now), 10);
    expect(await guard.isDuplicate(point(1))).toBe(false);
    now = 10_001;
    expect(await guard.isDuplicate(point(1))).toBe(false);
  });

  it('normalizes unsafe characters in dedupe keys', () => {
    const key = IdempotencyGuard.key({
      ...point(1),
      assetId: 'plant/a b',
    });
    expect(key).toMatch(/^[a-zA-Z0-9:._-]+$/);
  });
});
