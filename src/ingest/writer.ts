import { DiskBuffer } from '../buffering/disk-buffer.js';
import {
  normalizeTelemetry,
  parseTelemetryPayload,
  TelemetryValidationError,
  type TelemetryPoint,
} from '../domain/telemetry.js';
import { CircuitBreaker } from '../reliability/circuit-breaker.js';
import { IdempotencyGuard } from '../reliability/idempotency.js';
import { retryWithBackoff } from '../reliability/retry.js';
import type { SiteWiseSink } from './sitewise-client.js';

export interface DeadLetterQueue {
  send(points: TelemetryPoint[], reason: string): Promise<void>;
}

export type LogLevel = 'info' | 'warn' | 'error';
export type Logger = (level: LogLevel, message: string, meta?: Record<string, unknown>) => void;

const noopLogger: Logger = () => {};

export interface WriterOptions {
  sink: SiteWiseSink;
  buffer: DiskBuffer<TelemetryPoint>;
  guard: IdempotencyGuard;
  breaker: CircuitBreaker;
  dlq?: DeadLetterQueue;
  batchSize?: number;
  flushIntervalMs?: number;
  maxPending?: number;
  maxRetryAttempts?: number;
  onSpill?: (count: number) => void;
  logger?: Logger;
}

export interface IngestResult {
  accepted: number;
  duplicates: number;
  invalid: number;
  error: string | undefined;
}

export interface WriterStats {
  received: number;
  duplicates: number;
  invalid: number;
  written: number;
  failed: number;
  deadLettered: number;
  spilled: number;
  batches: number;
}

export class TelemetryWriter {
  private readonly queue: TelemetryPoint[] = [];
  private readonly batchSize: number;
  private readonly flushIntervalMs: number;
  private readonly maxPending: number;
  private readonly maxRetryAttempts: number;
  private readonly logger: Logger;
  private timer: NodeJS.Timeout | undefined;
  private flushing = false;

  private readonly stats: WriterStats = {
    received: 0,
    duplicates: 0,
    invalid: 0,
    written: 0,
    failed: 0,
    deadLettered: 0,
    spilled: 0,
    batches: 0,
  };

  constructor(private readonly options: WriterOptions) {
    this.batchSize = options.batchSize ?? 100;
    this.flushIntervalMs = options.flushIntervalMs ?? 250;
    this.maxPending = options.maxPending ?? 10_000;
    this.maxRetryAttempts = options.maxRetryAttempts ?? 5;
    this.logger = options.logger ?? noopLogger;
  }

  async ingest(raw: unknown): Promise<IngestResult> {
    let points: TelemetryPoint[];
    try {
      points = normalizeTelemetry(parseTelemetryPayload(raw));
    } catch (error) {
      const message = error instanceof TelemetryValidationError ? error.message : String(error);
      this.stats.invalid += 1;
      this.logger('warn', 'rejected invalid telemetry payload', { error: message });
      return { accepted: 0, duplicates: 0, invalid: 1, error: message };
    }

    const accepted: TelemetryPoint[] = [];
    let duplicates = 0;
    for (const point of points) {
      if (await this.options.guard.isDuplicate(point)) {
        duplicates += 1;
        continue;
      }
      accepted.push(point);
    }

    this.stats.duplicates += duplicates;
    if (accepted.length > 0) {
      this.stats.received += accepted.length;
      await this.enqueue(accepted);
    }
    return {
      accepted: accepted.length,
      duplicates,
      invalid: 0,
      error: undefined,
    };
  }

  private async enqueue(points: TelemetryPoint[]): Promise<void> {
    this.queue.push(...points);
    while (this.queue.length > this.maxPending) {
      const overflow = this.queue.length - this.maxPending;
      const spilled = this.queue.splice(0, Math.max(overflow, 1));
      await this.options.buffer.append(spilled);
      this.stats.spilled += spilled.length;
      this.options.onSpill?.(spilled.length);
      this.logger('warn', 'memory backpressure: spilled points to disk', { count: spilled.length });
    }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.flush().catch((error: unknown) => {
        this.logger('error', 'background flush failed', { error: String(error) });
      });
    }, this.flushIntervalMs);
    this.timer.unref?.();
  }

  async flush(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    try {
      await this.options.buffer.init();
      const stored = await this.options.buffer.readBatch(this.batchSize);
      const storedPoints = stored.flatMap((entry) => entry.items);
      const fromMemory = this.queue.splice(0, Math.max(0, this.batchSize - storedPoints.length));
      const batch = [...storedPoints, ...fromMemory];
      if (batch.length === 0) return;

      this.stats.batches += 1;
      try {
        const result = await this.options.breaker.execute(() =>
          retryWithBackoff(() => this.options.sink.write(batch), {
            maxAttempts: this.maxRetryAttempts,
            baseDelayMs: 25,
            maxDelayMs: 2_000,
            factor: 2,
            jitter: 0.3,
            shouldRetry: () => this.options.breaker.getState() !== 'OPEN',
          }),
        );

        await Promise.all(stored.map((entry) => this.options.buffer.ack(entry.id)));
        this.stats.written += batch.length - result.failed.length;
        if (result.failed.length > 0) {
          this.stats.failed += result.failed.length;
          await this.options.buffer.append(result.failed.map((item) => item.point));
          this.logger('warn', 'partial SiteWise batch; requeued rejected points', {
            count: result.failed.length,
          });
        }
      } catch (error) {
        this.stats.failed += batch.length;
        const reason = String(error);
        if (this.options.dlq) {
          await this.options.dlq.send(batch, reason);
          await Promise.all(stored.map((entry) => this.options.buffer.ack(entry.id)));
          this.stats.deadLettered += batch.length;
          this.logger('error', 'batch exhausted retries; moved to DLQ', {
            count: batch.length,
            reason,
          });
        } else {
          await this.options.buffer.append(fromMemory);
          this.logger('error', 'batch failed; kept on disk for replay', {
            count: batch.length,
            reason,
          });
        }
      }
    } finally {
      this.flushing = false;
    }
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    for (let i = 0; i < 1_000; i++) {
      await this.flush();
      if (this.queue.length === 0 && (await this.options.buffer.pendingCount()) === 0) break;
    }
  }

  getStats(): WriterStats {
    return { ...this.stats };
  }

  get pendingInMemory(): number {
    return this.queue.length;
  }
}
