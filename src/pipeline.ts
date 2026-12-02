import { DiskBuffer } from './buffering/disk-buffer.js';
import type { TelemetryPoint } from './domain/telemetry.js';
import { FakeSiteWiseSink } from './ingest/fake-sitewise.js';
import type { DeadLetterQueue, Logger, WriterOptions } from './ingest/writer.js';
import { TelemetryWriter } from './ingest/writer.js';
import type { SiteWiseSink } from './ingest/sitewise-client.js';
import { CircuitBreaker } from './reliability/circuit-breaker.js';
import { IdempotencyGuard, MemorySeenStore, type SeenStore } from './reliability/idempotency.js';

export interface PipelineOptions {
  sink?: SiteWiseSink;
  seenStore?: SeenStore;
  dlq?: DeadLetterQueue;
  bufferDir?: string;
  batchSize?: number;
  flushIntervalMs?: number;
  maxPending?: number;
  maxRetryAttempts?: number;
  logger?: Logger;
}

export interface Pipeline {
  writer: TelemetryWriter;
  sink: SiteWiseSink;
  buffer: DiskBuffer<TelemetryPoint>;
  guard: IdempotencyGuard;
  breaker: CircuitBreaker;
}

export function createPipeline(options: PipelineOptions = {}): Pipeline {
  const sink = options.sink ?? new FakeSiteWiseSink();
  const buffer = new DiskBuffer<TelemetryPoint>(options.bufferDir ?? './.buffer');
  const guard = new IdempotencyGuard(options.seenStore ?? new MemorySeenStore());
  const breaker = new CircuitBreaker({
    failureThreshold: 5,
    cooldownMs: 5_000,
    successThreshold: 2,
    onStateChange: (from, to) => {
      options.logger?.('warn', 'circuit breaker state change', { from, to });
    },
  });

  const writerOptions: WriterOptions = { sink, buffer, guard, breaker };
  if (options.batchSize !== undefined) writerOptions.batchSize = options.batchSize;
  if (options.flushIntervalMs !== undefined) {
    writerOptions.flushIntervalMs = options.flushIntervalMs;
  }
  if (options.maxPending !== undefined) writerOptions.maxPending = options.maxPending;
  if (options.maxRetryAttempts !== undefined) {
    writerOptions.maxRetryAttempts = options.maxRetryAttempts;
  }
  if (options.logger !== undefined) writerOptions.logger = options.logger;
  if (options.dlq !== undefined) writerOptions.dlq = options.dlq;

  const writer = new TelemetryWriter(writerOptions);
  return { writer, sink, buffer, guard, breaker };
}
