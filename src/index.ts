import { IoTSiteWiseClient } from '@aws-sdk/client-iotsitewise';
import { loadConfig } from './config.js';
import { FakeSiteWiseSink } from './ingest/fake-sitewise.js';
import { AwsSiteWiseSink } from './ingest/sitewise-client.js';
import { MqttSubscriber } from './mqtt/subscriber.js';
import { createPipeline } from './pipeline.js';
import { MqttPublisher } from './publisher/mqtt-publisher.js';
import { BessSimulator } from './publisher/simulator.js';

const logger = (level: string, message: string, meta?: Record<string, unknown>): void => {
  console.log(JSON.stringify({ level, message, ...meta, at: new Date().toISOString() }));
};

async function simulate(): Promise<void> {
  const config = loadConfig();
  const publisher = await MqttPublisher.connect({ url: config.mqttUrl });
  const simulator = new BessSimulator({
    plantId: config.plantId,
    onPublish: (topic, payload) => publisher.publish(topic, payload),
  });
  logger('info', 'simulator started', { url: config.mqttUrl, plantId: config.plantId });
  simulator.start();

  const shutdown = async (): Promise<void> => {
    await simulator.stop();
    await publisher.end();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

async function ingest(): Promise<void> {
  const config = loadConfig();
  const sink =
    config.sinkMode === 'aws'
      ? new AwsSiteWiseSink({
          client: process.env['AWS_REGION']
            ? new IoTSiteWiseClient({ region: process.env['AWS_REGION'] })
            : new IoTSiteWiseClient({}),
        })
      : new FakeSiteWiseSink();
  const { writer } = createPipeline({
    sink,
    bufferDir: config.bufferDir,
    batchSize: config.batchSize,
    flushIntervalMs: config.flushIntervalMs,
    logger,
  });

  const subscriber = await MqttSubscriber.connect({
    url: config.mqttUrl,
    topic: config.mqttTopic,
    onMessage: (_topic, payload) => {
      void writer.ingest(payload);
    },
  });
  writer.start();
  logger('info', 'ingest worker started', {
    url: config.mqttUrl,
    topic: config.mqttTopic,
    sinkMode: config.sinkMode,
  });

  const shutdown = async (): Promise<void> => {
    await subscriber.end();
    await writer.stop();
    logger('info', 'ingest worker stopped', { stats: writer.getStats() });
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command === 'simulate') return simulate();
  if (command === 'ingest') return ingest();
  console.log('Usage: bess-telemetry <simulate|ingest>');
  process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
