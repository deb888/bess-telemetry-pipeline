export interface AppConfig {
  mqttUrl: string;
  mqttTopic: string;
  plantId: string;
  bufferDir: string;
  sinkMode: 'fake' | 'aws';
  batchSize: number;
  flushIntervalMs: number;
}

export function loadConfig(): AppConfig {
  const sinkMode = process.env['SITEWISE_SINK_MODE'] ?? 'fake';
  if (sinkMode !== 'fake' && sinkMode !== 'aws') {
    throw new Error(`SITEWISE_SINK_MODE must be 'fake' or 'aws', got '${sinkMode}'`);
  }
  return {
    mqttUrl: process.env['MQTT_URL'] ?? 'mqtt://localhost:1883',
    mqttTopic: process.env['MQTT_TOPIC'] ?? 'bess/+/telemetry',
    plantId: process.env['BESS_PLANT_ID'] ?? 'north-plant',
    bufferDir: process.env['BUFFER_DIR'] ?? './.buffer',
    sinkMode,
    batchSize: Number(process.env['BATCH_SIZE'] ?? '100'),
    flushIntervalMs: Number(process.env['FLUSH_INTERVAL_MS'] ?? '250'),
  };
}
