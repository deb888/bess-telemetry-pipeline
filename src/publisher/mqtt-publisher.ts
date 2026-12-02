import mqtt, { type IClientOptions, type MqttClient } from 'mqtt';

export interface MqttConnectionOptions {
  url: string;
  username?: string;
  password?: string;
  ca?: string | Buffer;
  key?: string | Buffer;
  cert?: string | Buffer;
  rejectUnauthorized?: boolean;
}

export function buildClientOptions(options: MqttConnectionOptions): IClientOptions {
  const clientOptions: IClientOptions = {
    connectTimeout: 10_000,
    reconnectPeriod: 1_000,
  };
  if (options.username !== undefined) clientOptions.username = options.username;
  if (options.password !== undefined) clientOptions.password = options.password;
  if (options.ca !== undefined) clientOptions.ca = options.ca;
  if (options.key !== undefined) clientOptions.key = options.key;
  if (options.cert !== undefined) clientOptions.cert = options.cert;
  if (options.rejectUnauthorized !== undefined) {
    clientOptions.rejectUnauthorized = options.rejectUnauthorized;
  }
  return clientOptions;
}

export class MqttPublisher {
  private constructor(private readonly client: MqttClient) {}

  static async connect(options: MqttConnectionOptions): Promise<MqttPublisher> {
    const client = await mqtt.connectAsync(options.url, buildClientOptions(options));
    return new MqttPublisher(client);
  }

  async publish(topic: string, payload: unknown): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.client.publish(topic, JSON.stringify(payload), { qos: 1 }, (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  async end(): Promise<void> {
    await this.client.endAsync();
  }
}
