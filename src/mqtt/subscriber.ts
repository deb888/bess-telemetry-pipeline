import mqtt, { type MqttClient } from 'mqtt';
import { buildClientOptions, type MqttConnectionOptions } from '../publisher/mqtt-publisher.js';

export interface SubscriberOptions extends MqttConnectionOptions {
  topic: string;
  onMessage: (topic: string, payload: unknown) => void;
}

export class MqttSubscriber {
  private constructor(private readonly client: MqttClient) {}

  static async connect(options: SubscriberOptions): Promise<MqttSubscriber> {
    const client = await mqtt.connectAsync(options.url, buildClientOptions(options));
    await new Promise<void>((resolve, reject) => {
      client.subscribe(options.topic, { qos: 1 }, (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    client.on('message', (topic, buffer) => {
      try {
        options.onMessage(topic, JSON.parse(buffer.toString('utf8')));
      } catch {
        options.onMessage(topic, undefined);
      }
    });
    return new MqttSubscriber(client);
  }

  async end(): Promise<void> {
    await this.client.endAsync();
  }
}
