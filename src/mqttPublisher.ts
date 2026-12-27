import { randomBytes } from 'crypto';
import type { Logger } from 'homebridge';
import { connect, type MqttClient } from 'mqtt';
import { batteryLevelFromVoltage, type RuuviMeasurement } from './ruuviParser.js';

export interface MqttConfig {
  enabled?: boolean;
  url?: string;
  username?: string;
  password?: string;
  topic?: string;
  intervalSeconds?: number;
}

export interface MqttTag {
  name: string;
  mac: string;
}

export const DEFAULT_MQTT_TOPIC = 'ruuvi';
export const DEFAULT_MQTT_INTERVAL_SECONDS = 10;
const MQTT_PROTOCOLS = ['mqtt:', 'mqtts:', 'ws:', 'wss:'];

/**
 * Returns the MQTT server address from the config, or undefined when it is missing or not an MQTT address.
 */
export function mqttServerUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') {
    return undefined;
  }
  try {
    const url = new URL(value.trim());
    return MQTT_PROTOCOLS.includes(url.protocol) && url.hostname !== '' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Cleans a base topic from the config: no wildcards, no empty levels, never empty.
 */
export function mqttBaseTopic(value: unknown): string {
  if (typeof value !== 'string') {
    return DEFAULT_MQTT_TOPIC;
  }
  const levels = value
    .split('/')
    .map((level) => level.trim().replace(/[+#\s]/g, '_'))
    .filter((level) => level !== '');
  return levels.length > 0 ? levels.join('/') : DEFAULT_MQTT_TOPIC;
}

/**
 * A MAC address as one topic level: C4:C6:B4:21:2A:7A becomes C4C6B4212A7A.
 */
export function macTopicLevel(mac: string): string {
  return mac.toUpperCase().replace(/[^0-9A-Z]/g, '') || 'UNKNOWN';
}

/**
 * The server for the log, without any login that was put in the address.
 */
function serverName(url: string): string {
  try {
    const { protocol, host } = new URL(url);
    return `${protocol}//${host}`;
  } catch {
    return 'the MQTT server';
  }
}

/**
 * Publishes every parsed RuuviTag measurement to an MQTT server, for logging and for other
 * home automation. Every topic is retained, so a client that connects later still gets the
 * last value. Nothing is read from the server.
 */
export class RuuviMqttPublisher {
  private client?: MqttClient;
  private readonly url: string | undefined;
  private readonly topic: string;
  private readonly intervalMs: number;
  /** When each tag was last published, by MAC, for the minimum interval. */
  private readonly lastPublishedAt = new Map<string, number>();
  /** The last payload sent on each topic, so that unchanged values are not repeated. */
  private readonly lastPayloads = new Map<string, string>();
  private failures = 0;
  private everConnected = false;
  private stopped = false;

  constructor(
    private readonly config: MqttConfig,
    private readonly log: Logger,
    private readonly reconnectMs = 10_000,
  ) {
    this.url = mqttServerUrl(config.url);
    this.topic = mqttBaseTopic(config.topic);
    const seconds = Number(config.intervalSeconds);
    this.intervalMs = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : DEFAULT_MQTT_INTERVAL_SECONDS * 1000;
  }

  get availabilityTopic(): string {
    return `${this.topic}/availability`;
  }

  start(): void {
    if (!this.url) {
      this.log.error('MQTT is enabled but the server address is missing or not an MQTT address (mqtt://, mqtts://, ws:// or wss://). MQTT is off.');
      return;
    }
    const username = this.config.username || undefined;
    let password = this.config.password || undefined;
    if (password && !username) {
      // MQTT 3.1.1 has no password without a username; the library would fail silently on every try.
      this.log.warn('The MQTT password needs a username next to it. Connecting without a login.');
      password = undefined;
    }

    const client = connect(this.url, {
      clientId: `homebridge-ruuvi-sensors-${randomBytes(4).toString('hex')}`,
      username,
      password,
      reconnectPeriod: this.reconnectMs,
      connectTimeout: 15_000,
      // Only the latest values matter; nothing is kept while the server is away.
      queueQoSZero: false,
      resubscribe: false,
      will: { topic: this.availabilityTopic, payload: Buffer.from('offline'), qos: 0, retain: true },
    });
    this.client = client;

    client.on('connect', () => {
      const verb = this.everConnected ? 'Reconnected' : 'Connected';
      this.log.info(`${verb} to MQTT server ${serverName(this.url!)}, publishing under "${this.topic}/"`);
      this.everConnected = true;
      this.failures = 0;
      // The server may have lost the retained values while it was away.
      this.lastPayloads.clear();
      this.lastPublishedAt.clear();
      this.publish(this.availabilityTopic, 'online');
    });
    client.on('error', (error) => {
      this.failures += 1;
      const message = `MQTT problem with ${serverName(this.url!)}: ${error.message}`;
      if (this.failures === 1) {
        this.log.warn(message);
      } else {
        this.log.debug(message);
      }
    });
    client.on('close', () => {
      if (!this.stopped) {
        this.log.debug(`The connection to MQTT server ${serverName(this.url!)} closed`);
      }
    });
  }

  /**
   * Publishes one measurement, unless the tag was published less than the minimum interval ago.
   */
  publishMeasurement(tag: MqttTag, data: RuuviMeasurement): void {
    if (!this.client?.connected) {
      return;
    }
    const mac = tag.mac.toUpperCase();
    const now = Date.now();
    const last = this.lastPublishedAt.get(mac);
    if (last !== undefined && now - last < this.intervalMs) {
      return;
    }
    this.lastPublishedAt.set(mac, now);

    const batteryLevel = data.batteryVoltage === undefined
      ? null
      : Math.round(batteryLevelFromVoltage(data.batteryVoltage) * 10) / 10;
    const values: Record<string, string | number | boolean | null> = {
      name: tag.name,
      mac,
      dataFormat: data.dataFormat,
      temperature: data.temperature,
      humidity: data.humidity,
      pressure: data.pressure,
      batteryVoltage: data.batteryVoltage ?? null,
      batteryLevel,
      lowBattery: batteryLevel === null ? null : batteryLevel < 20,
    };

    const base = `${this.topic}/${macTopicLevel(mac)}`;
    for (const [key, value] of Object.entries(values)) {
      this.publish(`${base}/${key}`, JSON.stringify(value));
    }
    this.publish(`${base}/state`, JSON.stringify({ ...values, time: new Date(now).toISOString() }));
  }

  async stop(): Promise<void> {
    this.stopped = true;
    const client = this.client;
    if (!client) {
      return;
    }
    this.client = undefined;
    try {
      if (client.connected) {
        await client.publishAsync(this.availabilityTopic, 'offline', { retain: true });
      }
      await client.endAsync();
    } catch (error) {
      this.log.debug(`MQTT did not close cleanly: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private publish(topic: string, payload: string): void {
    if (this.lastPayloads.get(topic) === payload) {
      return;
    }
    this.lastPayloads.set(topic, payload);
    this.client?.publish(topic, payload, { retain: true, qos: 0 }, (error) => {
      if (error) {
        this.lastPayloads.delete(topic);
        this.log.debug(`MQTT could not publish ${topic}: ${error.message}`);
      }
    });
  }
}
