import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FakeSiteWiseSink } from '../src/ingest/fake-sitewise.js';
import { createPipeline } from '../src/pipeline.js';
import { BessSimulator } from '../src/publisher/simulator.js';

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
}

async function scenarioSteadyState(): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bess-e2e-steady-'));
  const sink = new FakeSiteWiseSink({ failNext: 1, latencyMs: 1 });
  const pipeline = createPipeline({
    sink,
    bufferDir: dir,
    batchSize: 64,
    flushIntervalMs: 10_000,
  });
  const simulator = new BessSimulator({
    plantId: 'north-plant',
    deviceCount: 4,
    faultRate: 0.25,
    seed: 42,
    onPublish: () => undefined,
  });

  let accepted = 0;
  let duplicates = 0;
  for (let i = 0; i < 40; i++) {
    const { topic, payload } = simulator.tick();
    assert(topic === 'bess/north-plant/telemetry', 'topic is correct');
    const result = await pipeline.writer.ingest(payload);
    accepted += result.accepted;
    duplicates += result.duplicates;
  }
  await pipeline.writer.stop();

  assert(accepted > 0, 'some points were accepted');
  assert(duplicates > 0, 'duplicate injection exercised dedupe');
  assert(sink.totalPoints === accepted, `all accepted points landed in SiteWise (${sink.totalPoints} vs ${accepted})`);
  assert(pipeline.writer.getStats().deadLettered === 0, 'nothing dead-lettered');
  assert((await pipeline.buffer.pendingCount()) === 0, 'disk buffer drained');
  console.log(
    `PASS steady-state: ${accepted} points written, ${duplicates} duplicates filtered, ${pipeline.writer.getStats().batches} batches`,
  );
  await fs.rm(dir, { recursive: true, force: true });
}

async function scenarioDiskReplay(): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bess-e2e-replay-'));
  const sink = new FakeSiteWiseSink({ failNext: 50 });
  const pipeline = createPipeline({
    sink,
    bufferDir: dir,
    batchSize: 128,
    flushIntervalMs: 10_000,
    maxRetryAttempts: 2,
  });
  const simulator = new BessSimulator({
    plantId: 'south-plant',
    deviceCount: 2,
    faultRate: 0,
    seed: 7,
    onPublish: () => undefined,
  });

  let accepted = 0;
  for (let i = 0; i < 10; i++) {
    const result = await pipeline.writer.ingest(simulator.tick().payload);
    accepted += result.accepted;
  }
  await pipeline.writer.flush();

  assert(sink.totalPoints === 0, 'outage produced no writes');
  assert((await pipeline.buffer.pendingCount()) > 0, 'points durably buffered on disk during outage');

  sink.setFailureRemaining(0);
  await pipeline.writer.stop();

  assert(sink.totalPoints === accepted, `replay delivered all ${accepted} points after recovery`);
  assert((await pipeline.buffer.pendingCount()) === 0, 'disk buffer empty after replay');
  console.log(`PASS disk-replay: ${accepted} points survived a full SiteWise outage`);
  await fs.rm(dir, { recursive: true, force: true });
}

async function main(): Promise<void> {
  await scenarioSteadyState();
  await scenarioDiskReplay();
  console.log('ALL LOCAL E2E SCENARIOS PASSED');
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
