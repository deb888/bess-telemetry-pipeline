import type { TelemetryPoint } from '../domain/telemetry.js';

export interface SeenStore {
  has(key: string): Promise<boolean>;
  put(key: string, ttlSeconds: number): Promise<void>;
}

export class MemorySeenStore implements SeenStore {
  private readonly entries = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  async has(key: string): Promise<boolean> {
    const expiresAt = this.entries.get(key);
    if (expiresAt === undefined) return false;
    if (expiresAt <= this.now()) {
      this.entries.delete(key);
      return false;
    }
    return true;
  }

  async put(key: string, ttlSeconds: number): Promise<void> {
    this.entries.set(key, this.now() + ttlSeconds * 1000);
  }

  get size(): number {
    return this.entries.size;
  }
}

export class IdempotencyGuard {
  constructor(
    private readonly store: SeenStore,
    private readonly ttlSeconds = 24 * 60 * 60,
  ) {}

  static key(point: TelemetryPoint): string {
    return `${point.assetId}:${point.propertyId}:${point.sequence}`
      .replace(/[^a-zA-Z0-9:._-]/g, '_')
      .slice(0, 400);
  }

  async isDuplicate(point: TelemetryPoint): Promise<boolean> {
    const key = IdempotencyGuard.key(point);
    if (await this.store.has(key)) return true;
    await this.store.put(key, this.ttlSeconds);
    return false;
  }
}
