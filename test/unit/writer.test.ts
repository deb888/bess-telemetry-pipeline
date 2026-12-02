import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DiskBuffer } from '../../src/buffering/disk-buffer.js';
import type { TelemetryPayload, TelemetryPoint } from '../../src/domain/telemetry.js';
import { FakeSiteWiseSink } from '../../src/ingest/fake-sitewise.js';
import type { WriteResult } from '../../src/ingest/sitewise-client.js';
import { TelemetryWriter, type DeadLetterQueue } from '../../src/ingest/writer.js';
import { CircuitBreaker } from '../../src/reliability/circuit-breaker.js';
import { IdempotencyGuard, MemorySeenStore } from '../../src/reliability/idempotency.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

const payload = (): TelemetryPayload => ({
  schema: 'bess.telemetry.v1',
  plantId: 'north-plant',
  deviceId: 'rack-01',
  timestampMs: Date.now(),
  sequence: 1,
  points: [
    { property: 'soc', value: 70 },
    { property: 'voltage', value: 800 },
  ],
});

async function setup(overrides: {
  sink?: FakeSiteWiseSink;
  dlq?: DeadLetterQueue;
  maxRetryAttempts?: number;
} = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bess-writer-'));
  directories.push(dir);
  const sink = overrides.sink ?? new FakeSiteWiseSink();
  const deadLetters: TelemetryPoint[] = [];
  const dlq: DeadLetterQueue = overrides.dlq ?? {
    send: async (points) => {
      deadLetters.push(...points);
    },
  };
  const writer = new TelemetryWriter({
    sink,
    buffer: new DiskBuffer<TelemetryPoint>(dir),
    guard: new IdempotencyGuard(new MemorySeenStore()),
    breaker: new CircuitBreaker({ failureThreshold: 5, cooldownMs: 1_000 }),
    dlq,
    batchSize: 10,
    flushIntervalMs: 10_000,
    maxRetryAttempts: overrides.maxRetryAttempts ?? 2,
  });
  return { writer, sink, deadLetters, dir };
}

describe('TelemetryWriter', () => {
  it('filters duplicate payloads before writing', async () => {
    const { writer, sink } = await setup();
    const first = await writer.ingest(payload());
    const second = await writer.ingest(payload());
    expect(first.accepted).toBe(2);
    expect(second.accepted).toBe(0);
    expect(second.duplicates).toBe(2);
    await writer.stop();
    expect(sink.totalPoints).toBe(2);
  });

  it('moves exhausted batches to the DLQ', async () => {
    const { writer, deadLetters } = await setup({
      sink: new FakeSiteWiseSink({ failNext: 10 }),
    });
    await writer.ingest(payload());
    await writer.flush();
    expect(deadLetters).toHaveLength(2);
    expect(writer.getStats().deadLettered).toBe(2);
  });

  it('requeues partially rejected points', async () => {
    const rejecting: WriteResult = { failed: [] };
    let calls = 0;
    const sink = {
      write: async (points: TelemetryPoint[]): Promise<WriteResult> => {
        calls += 1;
        if (calls === 1) {
          return { failed: points.slice(0, 1).map((point) => ({ point, reason: 'throttled' })) };
        }
        return rejecting;
      },
    };
    const { writer } = await setup({ sink: sink as unknown as FakeSiteWiseSink });
    await writer.ingest(payload());
    await writer.stop();
    expect(writer.getStats().failed).toBe(1);
    expect(calls).toBeGreaterThanOrEqual(2);
  });
});
