import mqtt, { type MqttClient } from "mqtt";
import type { AppConfig } from "./config.js";
import type { DeviceStatus, Occupancy } from "./types.js";

export interface MqttServiceCallbacks {
  onDeviceStatus: (status: DeviceStatus) => void;
  onOccupancy: (state: Exclude<Occupancy, null>) => void;
}

export class MqttService {
  private client: MqttClient | null = null;
  private readonly deviceStatusTopic: string;
  private readonly occupancyTopic: string;
  private readonly ledResponseTopic: string;

  constructor(
    private readonly config: AppConfig,
    private readonly callbacks: MqttServiceCallbacks,
  ) {
    this.deviceStatusTopic = `${config.topicPrefix}/status`;
    this.occupancyTopic = `${config.topicPrefix}/d6`;
    this.ledResponseTopic = `${config.topicPrefix}/led/status/set`;
  }

  start(): void {
    this.client = mqtt.connect(this.config.mqttUrl, {
      reconnectPeriod: 5_000,
      connectTimeout: 15_000,
      ...(this.config.mqttUsername ? { username: this.config.mqttUsername } : {}),
      ...(this.config.mqttPassword ? { password: this.config.mqttPassword } : {}),
    });

    this.client.on("connect", () => {
      console.info(`Connected to MQTT at ${this.config.mqttUrl}`);
      this.client?.subscribe([this.deviceStatusTopic, this.occupancyTopic], { qos: 1 }, (error) => {
        if (error) console.error("Could not subscribe to device topics:", error);
        else console.info(`Subscribed to ${this.deviceStatusTopic} and ${this.occupancyTopic}`);
      });
    });

    this.client.on("message", (topic, payload) => this.handleMessage(topic, payload.toString("utf8")));
    this.client.on("error", (error) => console.error("MQTT client error:", error));
    this.client.on("offline", () => this.callbacks.onDeviceStatus("offline"));
  }

  publishLedResponse(state: Exclude<Occupancy, null>): void {
    if (!this.client?.connected) return;
    const color = state === "ON" ? this.config.occupiedColor : this.config.emptyColor;
    this.client.publish(this.ledResponseTopic, color, { qos: 0, retain: false }, (error) => {
      if (error) console.error("Could not publish the LED response:", error);
      else console.info(`Published LED response ${color} to ${this.ledResponseTopic}`);
    });
  }

  close(): void {
    this.client?.end();
  }

  private handleMessage(topic: string, payload: string): void {
    const value = payload.trim().toUpperCase();
    if (topic === this.deviceStatusTopic) {
      if (value !== "ONLINE" && value !== "OFFLINE") {
        console.warn(`Ignoring unexpected device status: ${value}`);
        return;
      }
      this.callbacks.onDeviceStatus(value.toLowerCase() as DeviceStatus);
      return;
    }

    if (topic === this.occupancyTopic) {
      if (value !== "ON" && value !== "OFF") {
        console.warn(`Ignoring unexpected D6 state: ${value}`);
        return;
      }
      this.callbacks.onOccupancy(value);
    }
  }
}
