import type { TelemetryPayload } from '../domain/telemetry.js';

export interface SimulatorOptions {
  plantId: string;
  deviceCount?: number;
  intervalMs?: number;
  faultRate?: number;
  onPublish: (topic: string, payload: TelemetryPayload) => Promise<void> | void;
  now?: () => number;
  seed?: number;
}

export interface SimulatedTick {
  topic: string;
  payload: TelemetryPayload;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export class BessSimulator {
  private timer: NodeJS.Timeout | undefined;
  private tickCount = 0;
  private readonly sequences = new Map<string, number>();
  private readonly deviceCount: number;
  private readonly intervalMs: number;
  private readonly faultRate: number;
  private readonly now: () => number;
  private readonly seed: number;

  constructor(private readonly options: SimulatorOptions) {
    this.deviceCount = options.deviceCount ?? 4;
    this.intervalMs = options.intervalMs ?? 1000;
    this.faultRate = options.faultRate ?? 0.05;
    this.now = options.now ?? Date.now;
    this.seed = options.seed ?? 1;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      const { topic, payload } = this.tick();
      void Promise.resolve(this.options.onPublish(topic, payload)).catch(() => undefined);
    }, this.intervalMs);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  tick(): SimulatedTick {
    this.tickCount += 1;
    const deviceIndex = (this.tickCount - 1) % this.deviceCount;
    const deviceId = `rack-${String(deviceIndex + 1).padStart(2, '0')}`;
    const now = this.now();
    const t = now / 1000 + this.seed;
    const nextSequence = (this.sequences.get(deviceId) ?? 0) + 1;
    this.sequences.set(deviceId, nextSequence);

    const fault = Math.random() < this.faultRate;
    const isDuplicate = fault && Math.random() < 0.5;
    const sequence = isDuplicate ? Math.max(0, nextSequence - 1) : nextSequence;

    const payload: TelemetryPayload = {
      schema: 'bess.telemetry.v1',
      plantId: this.options.plantId,
      deviceId,
      timestampMs: now,
      sequence,
      points: [
        { property: 'soc', value: fault && !isDuplicate ? 150 : clamp(70 + 12 * Math.sin(t / 600 + deviceIndex), 10, 95) },
        { property: 'soh', value: 96.5 - deviceIndex * 0.2 },
        { property: 'voltage', value: 800 + 8 * Math.sin(t / 30 + deviceIndex) },
        { property: 'current', value: 220 * Math.sin(t / 20 + deviceIndex) },
        { property: 'temperature_c', value: 28 + 4 * Math.sin(t / 300 + deviceIndex) },
        { property: 'active_power_mw', value: 12 + 3 * Math.sin(t / 45 + deviceIndex) },
        { property: 'frequency_hz', value: 50 + 0.03 * Math.sin(t / 5) },
        { property: 'cycle_count', value: 1240 + deviceIndex },
      ],
    };

    return { topic: `bess/${this.options.plantId}/telemetry`, payload };
  }
}
