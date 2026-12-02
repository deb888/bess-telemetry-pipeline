import type { TelemetryPoint } from '../domain/telemetry.js';

export interface WriteResult {
  failed: { point: TelemetryPoint; reason: string }[];
}

export interface SiteWiseSink {
  write(points: TelemetryPoint[]): Promise<WriteResult>;
}

export type PropertyResolver = (point: TelemetryPoint) => {
  assetId: string;
  propertyId?: string;
  propertyAlias?: string;
};

export interface AwsSiteWiseSinkOptions {
  client: {
    send(command: any): Promise<unknown>;
  };
  resolveProperty?: PropertyResolver;
}

interface ErrorEntry {
  entryId?: string;
  errors?: { code?: string; message?: string }[];
}

export class AwsSiteWiseSink implements SiteWiseSink {
  constructor(private readonly options: AwsSiteWiseSinkOptions) {}

  async write(points: TelemetryPoint[]): Promise<WriteResult> {
    const { BatchPutAssetPropertyValueCommand } = await import(
      '@aws-sdk/client-iotsitewise'
    );

    const entries = points.map((point, index) => {
      const resolved = this.options.resolveProperty?.(point) ?? {
        assetId: point.assetId,
        propertyId: point.propertyId,
      };
      const seconds = Math.floor(point.timestampMs / 1000);
      return {
        entryId: `entry-${index}`,
        assetId: resolved.assetId,
        ...(resolved.propertyId ? { propertyId: resolved.propertyId } : {}),
        ...(resolved.propertyAlias ? { propertyAlias: resolved.propertyAlias } : {}),
        propertyValues: [
          {
            timestamp: {
              timeInSeconds: seconds,
              offsetInNanos: (point.timestampMs - seconds * 1000) * 1_000_000,
            },
            value: { doubleValue: point.value },
            quality: point.quality,
          },
        ],
      };
    });

    const response = (await this.options.client.send(
      new BatchPutAssetPropertyValueCommand({ entries }),
    )) as { errorEntries?: ErrorEntry[] };

    const erroredIndexes = new Set<number>();
    for (const entry of response.errorEntries ?? []) {
      const match = /^entry-(\d+)$/.exec(entry.entryId ?? '');
      if (match?.[1]) erroredIndexes.add(Number(match[1]));
    }

    if (erroredIndexes.size === 0) return { failed: [] };

    return {
      failed: points
        .filter((_point, index) => erroredIndexes.has(index))
        .map((point) => ({ point, reason: 'sitewise_rejected_entry' })),
    };
  }
}
