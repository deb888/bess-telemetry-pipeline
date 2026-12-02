import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeSiteWiseSink } from '../../src/ingest/fake-sitewise.js';
import { createPipeline } from '../../src/pipeline.js';
import { BessSimulator } from '../../src/publisher/simulator.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  directories.push(dir);
  return dir;
}

describe('local end-to-end pipeline', () => {
  it('delivers simulated SCADA telemetry with dedupe and outage replay', async () => {
    const sink = new FakeSiteWiseSink({ failNext: 1 });
    const { writer, buffer } = createPipeline({
      sink,
      bufferDir: await tempDir('bess-it-'),
      batchSize: 32,
      flushIntervalMs: 10_000,
    });

    const simulator = new BessSimulator({
      plantId: 'north-plant',
      deviceCount: 3,
      faultRate: 0.3,
      seed: 99,
      onPublish: () => undefined,
    });

    let accepted = 0;
    let duplicates = 0;
    for (let i = 0; i < 30; i++) {
      const result = await writer.ingest(simulator.tick().payload);
      accepted += result.accepted;
      duplicates += result.duplicates;
    }
    expect(duplicates).toBeGreaterThan(0);

    await writer.stop();
    expect(sink.totalPoints).toBe(accepted);
    expect(await buffer.pendingCount()).toBe(0);
  });

  it('never loses points during a full sink outage', async () => {
    const sink = new FakeSiteWiseSink({ failNext: 20 });
    const { writer, buffer } = createPipeline({
      sink,
      bufferDir: await tempDir('bess-outage-'),
      batchSize: 64,
      flushIntervalMs: 10_000,
      maxRetryAttempts: 2,
    });
    const simulator = new BessSimulator({
      plantId: 'south-plant',
      deviceCount: 1,
      faultRate: 0,
      seed: 3,
      onPublish: () => undefined,
    });

    await writer.ingest(simulator.tick().payload);
    const first = writer.getStats().received;
    await writer.flush();
    expect(sink.totalPoints).toBe(0);
    expect(await buffer.pendingCount()).toBeGreaterThan(0);

    sink.setFailureRemaining(0);
    await writer.stop();
    expect(sink.totalPoints).toBe(first);
    expect(await buffer.pendingCount()).toBe(0);
  });
});
