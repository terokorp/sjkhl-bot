import mqtt, { type MqttClient } from "mqtt";
import type { AppConfig } from "./config.js";
import type { DeviceStatus, Occupancy, PrinterStatus } from "./types.js";

export interface MqttServiceCallbacks {
  onDeviceStatus: (status: DeviceStatus) => void;
  onOccupancy: (state: Exclude<Occupancy, null>, retained: boolean) => void;
  onOpenHouse: (state: Exclude<Occupancy, null>, retained: boolean) => void;
  onPrinterStatus: (status: PrinterStatus, retained: boolean) => void;
  onPrinterAvailability: (availability: "online" | "offline", retained: boolean) => void;
}

export class MqttService {
  private client: MqttClient | null = null;
  private readonly deviceStatusTopic: string;
  private readonly occupancyTopic: string;
  private readonly openHouseTopic: string;
  private readonly legacyOccupancyTopic: string;
  private readonly legacyOpenHouseTopic: string;
  private readonly ledResponseTopic: string;
  private readonly printerStateTopic: string;
  private readonly legacyPrinterStateTopic: string;
  private readonly printerRemainingTopic: string;
  private readonly printerAvailabilityTopic: string;
  private printerStatus: PrinterStatus = { availability: null, state: null, remainingMinutes: null };

  constructor(
    private readonly config: AppConfig,
    private readonly callbacks: MqttServiceCallbacks,
  ) {
    this.deviceStatusTopic = `${config.topicPrefix}/status`;
    this.occupancyTopic = `${config.topicPrefix}/input0`;
    this.openHouseTopic = `${config.topicPrefix}/input1`;
    this.legacyOccupancyTopic = `${config.topicPrefix}/d6`;
    this.legacyOpenHouseTopic = `${config.topicPrefix}/d7`;
    this.ledResponseTopic = `${config.topicPrefix}/led/status/set`;
    this.printerStateTopic = `${config.printerTopic}/print/gcode_state`;
    this.legacyPrinterStateTopic = `${config.printerTopic}/print/state`;
    this.printerRemainingTopic = `${config.printerTopic}/print/mc_remaining_time`;
    this.printerAvailabilityTopic = `${config.printerTopic}/status`;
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
      this.client?.subscribe([this.deviceStatusTopic, this.occupancyTopic, this.openHouseTopic, this.legacyOccupancyTopic, this.legacyOpenHouseTopic, this.printerStateTopic, this.legacyPrinterStateTopic, this.printerRemainingTopic, this.printerAvailabilityTopic], { qos: 1 }, (error, granted) => {
        if (error) console.error("Could not subscribe to device topics:", error);
        else {
          const availabilityGrant = granted?.find((grant) => grant.topic === this.printerAvailabilityTopic);
          if (!availabilityGrant || availabilityGrant.qos === 128) {
            console.error(`MQTT broker did not grant subscription to ${this.printerAvailabilityTopic}`);
          } else {
            console.info(`Subscribed to device topics under ${this.config.topicPrefix} and printer topics under ${this.config.printerTopic}`);
            console.info(`MQTT granted subscription to ${this.printerAvailabilityTopic} at QoS ${availabilityGrant.qos}`);
          }
        }
      });
    });

    this.client.on("message", (topic, payload, packet) => this.handleMessage(topic, payload.toString("utf8"), packet.retain));
    this.client.on("error", (error) => console.error("MQTT client error:", error));
    this.client.on("offline", () => this.callbacks.onDeviceStatus("offline"));
  }

  publishLedResponse(state: Exclude<Occupancy, null>): void {
    if (!this.client?.connected) return;
    const color = state === "ON" ? this.config.occupiedColor : this.config.emptyColor;
    this.publishLedColor(color);
  }

  publishPendingLed(): void {
    this.publishLedColor(this.config.pendingColor);
  }

  publishOpenHousePendingLed(): void {
    this.publishLedColor(this.config.openHousePendingColor);
  }

  publishOpenHouseLed(): void {
    this.publishLedColor(this.config.openHouseColor);
  }

  private publishLedColor(color: string): void {
    if (!this.client?.connected) return;
    this.client.publish(this.ledResponseTopic, color, { qos: 0, retain: false }, (error) => {
      if (error) console.error("Could not publish the LED response:", error);
      else console.info(`Published LED response ${color} to ${this.ledResponseTopic}`);
    });
  }

  close(): void {
    this.client?.end();
  }

  private handleMessage(topic: string, payload: string, retained: boolean): void {
    const value = payload.trim().toUpperCase();
    if (topic === this.printerAvailabilityTopic) {
      if (value !== "ONLINE" && value !== "OFFLINE") {
        console.warn(`Ignoring unexpected printer availability: ${value}`);
        return;
      }
      console.info(`Received printer availability ${value.toLowerCase()} from ${topic} (retained: ${retained})`);
      this.printerStatus = {
        availability: value.toLowerCase() as "online" | "offline",
        state: null,
        remainingMinutes: null,
      };
      this.callbacks.onPrinterAvailability(value.toLowerCase() as "online" | "offline", retained);
      return;
    }
    if (topic === this.printerStateTopic || topic === this.legacyPrinterStateTopic) {
      const state = value || "UNKNOWN";
      console.info(`Received printer state ${state} from ${topic} (retained: ${retained})`);
      this.printerStatus = { ...this.printerStatus, state };
      this.callbacks.onPrinterStatus(this.printerStatus, retained);
      return;
    }
    if (topic === this.printerRemainingTopic) {
      const remainingMinutes = /^\d+$/.test(payload.trim()) ? Number(payload.trim()) : null;
      console.info(`Received printer remaining time ${payload.trim()} from ${topic}; parsed minutes: ${remainingMinutes ?? "unavailable"} (retained: ${retained})`);
      this.printerStatus = { ...this.printerStatus, remainingMinutes };
      this.callbacks.onPrinterStatus(this.printerStatus, retained);
      return;
    }
    if (topic === this.deviceStatusTopic) {
      if (value !== "ONLINE" && value !== "OFFLINE") {
        console.warn(`Ignoring unexpected device status: ${value}`);
        return;
      }
      this.callbacks.onDeviceStatus(value.toLowerCase() as DeviceStatus);
      return;
    }

    if (topic === this.occupancyTopic || topic === this.legacyOccupancyTopic) {
      if (value !== "ON" && value !== "OFF") {
        console.warn(`Ignoring unexpected D6 state: ${value}`);
        return;
      }
      this.callbacks.onDeviceStatus("online");
      this.callbacks.onOccupancy(value, retained);
      return;
    }

    if (topic === this.openHouseTopic || topic === this.legacyOpenHouseTopic) {
      if (value !== "ON" && value !== "OFF") {
        console.warn(`Ignoring unexpected D7 state: ${value}`);
        return;
      }
      this.callbacks.onDeviceStatus("online");
      // D7 is debounced by the bot too. Retained state initializes its
      // baseline but is never announced as a fresh open house event.
      this.callbacks.onOpenHouse(value, retained);
    }
  }
}
