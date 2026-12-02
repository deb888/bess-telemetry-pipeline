import type { TelemetryPoint } from '../domain/telemetry.js';
import type { SiteWiseSink, WriteResult } from './sitewise-client.js';

export interface FakeSiteWiseOptions {
  failureRate?: number;
  latencyMs?: number;
  failNext?: number;
}

export class FakeSiteWiseSink implements SiteWiseSink {
  private readonly values = new Map<string, TelemetryPoint[]>();
  private writes = 0;
  private rejected = 0;
  private remainingFailures: number;

  constructor(private readonly options: FakeSiteWiseOptions = {}) {
    this.remainingFailures = options.failNext ?? 0;
  }

  async write(points: TelemetryPoint[]): Promise<WriteResult> {
    this.writes += 1;
    if (this.options.latencyMs) {
      await new Promise((resolve) => setTimeout(resolve, this.options.latencyMs));
    }
    if (this.remainingFailures > 0) {
      this.remainingFailures -= 1;
      this.rejected += points.length;
      throw new Error('simulated SiteWise outage');
    }
    if (this.options.failureRate && Math.random() < this.options.failureRate) {
      this.rejected += points.length;
      throw new Error('simulated SiteWise rejection');
    }

    for (const point of points) {
      const key = `${point.assetId}:${point.propertyId}`;
      const series = this.values.get(key) ?? [];
      series.push(point);
      series.sort((a, b) => a.timestampMs - b.timestampMs);
      this.values.set(key, series);
    }
    return { failed: [] };
  }

  valuesFor(assetId: string, propertyId: string): TelemetryPoint[] {
    return [...(this.values.get(`${assetId}:${propertyId}`) ?? [])];
  }

  get totalPoints(): number {
    let total = 0;
    for (const series of this.values.values()) total += series.length;
    return total;
  }

  get writeCalls(): number {
    return this.writes;
  }

  get rejectedPoints(): number {
    return this.rejected;
  }

  setFailureRemaining(count: number): void {
    this.remainingFailures = count;
  }

  setFailureRate(rate: number): void {
    this.options.failureRate = rate;
  }

  reset(): void {
    this.values.clear();
    this.writes = 0;
    this.rejected = 0;
    this.remainingFailures = this.options.failNext ?? 0;
  }
}
