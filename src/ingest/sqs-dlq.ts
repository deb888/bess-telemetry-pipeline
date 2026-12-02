import { SendMessageBatchCommand, type SQSClient } from '@aws-sdk/client-sqs';
import type { TelemetryPoint } from '../domain/telemetry.js';
import type { DeadLetterQueue } from './writer.js';

export class SqsDeadLetterQueue implements DeadLetterQueue {
  constructor(
    private readonly client: SQSClient,
    private readonly queueUrl: string,
  ) {}

  async send(points: TelemetryPoint[], reason: string): Promise<void> {
    for (let i = 0; i < points.length; i += 10) {
      const chunk = points.slice(i, i + 10);
      await this.client.send(
        new SendMessageBatchCommand({
          QueueUrl: this.queueUrl,
          Entries: chunk.map((point, index) => ({
            Id: String(index),
            MessageBody: JSON.stringify({ reason, point }),
          })),
        }),
      );
    }
  }
}
