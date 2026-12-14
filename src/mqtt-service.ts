import mqtt, { type MqttClient } from "mqtt";
import type { AppConfig } from "./config.js";
import type { DeviceStatus, Occupancy, PrinterStatus } from "./types.js";

export interface MqttServiceCallbacks {
  onDeviceStatus: (status: DeviceStatus) => void;
  onOccupancy: (state: Exclude<Occupancy, null>, retained: boolean) => void;
  onOpenHouse: (state: Exclude<Occupancy, null>, retained: boolean) => void;
  onPrinterStatus: (printerId: string, status: PrinterStatus, retained: boolean) => void;
  onPrinterAvailability: (printerId: string, availability: "online" | "offline", retained: boolean) => void;
}

export class MqttService {
  private client: MqttClient | null = null;
  private readonly directClients = new Map<string, MqttClient>();
  private readonly printerStatuses = new Map<string, PrinterStatus>();
  private readonly bridgeReportTopics = new Map<string, string>();
  private readonly bridgeAvailabilityTopics = new Map<string, string>();
  private readonly deviceStatusTopic: string;
  private readonly occupancyTopic: string;
  private readonly openHouseTopic: string;
  private readonly legacyOccupancyTopic: string;
  private readonly legacyOpenHouseTopic: string;
  private readonly ledResponseTopic: string;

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
    for (const printer of config.printers) {
      this.printerStatuses.set(printer.id, { availability: null, state: null, remainingMinutes: null });
      if (printer.connection === "bridge") {
        this.bridgeReportTopics.set(printer.topic, printer.id);
        this.bridgeAvailabilityTopics.set(`${printer.topic}/status`, printer.id);
      }
    }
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
      const topics = [
        this.deviceStatusTopic,
        this.occupancyTopic,
        this.openHouseTopic,
        this.legacyOccupancyTopic,
        this.legacyOpenHouseTopic,
        ...this.bridgeReportTopics.keys(),
        ...this.bridgeAvailabilityTopics.keys(),
      ];
      this.client?.subscribe(topics, { qos: 1 }, (error, granted) => {
        if (error) console.error("Could not subscribe to MQTT topics:", error.message);
        else {
          const denied = granted?.filter((grant) => grant.qos === 128) ?? [];
          if (denied.length) console.error(`MQTT broker denied subscriptions: ${denied.map((grant) => grant.topic).join(", ")}`);
          else console.info(`Subscribed to device topics and ${this.bridgeReportTopics.size} bridged printer report(s)`);
        }
      });
    });

    this.client.on("message", (topic, payload, packet) => this.handleBrokerMessage(topic, payload.toString("utf8"), packet.retain));
    this.client.on("error", (error) => console.error("MQTT client error:", error));
    this.client.on("offline", () => this.callbacks.onDeviceStatus("offline"));
    for (const printer of this.config.printers) {
      if (printer.connection === "direct") this.connectDirectPrinter(printer);
    }
  }

  private connectDirectPrinter(printer: Extract<AppConfig["printers"][number], { connection: "direct" }>): void {
    const client = mqtt.connect(`mqtts://${printer.host}:8883`, {
      username: "bblp",
      password: printer.accessCode,
      clientId: `sjkhl-bot-${printer.id}-${process.pid}`.slice(0, 64),
      // Bambu printers use a self-signed certificate for local MQTT.
      rejectUnauthorized: false,
      reconnectPeriod: 5_000,
      connectTimeout: 15_000,
      clean: true,
    });
    this.directClients.set(printer.id, client);
    const topic = `device/${printer.serial}/report`;
    client.on("connect", () => {
      this.setPrinterAvailability(printer.id, "online", false);
      client.subscribe(topic, { qos: 0 }, (error) => {
        if (error) console.error(`Could not subscribe to reports for ${printer.name}: ${error.message}`);
        else console.info(`Subscribed to ${topic} on ${printer.name}`);
      });
    });
    client.on("message", (_topic, payload, packet) => this.handlePrinterReport(printer.id, payload.toString("utf8"), packet.retain));
    client.on("close", () => this.setPrinterAvailability(printer.id, "offline", false));
    client.on("error", (error) => console.error(`Printer MQTT error (${printer.name}):`, error.message));
  }

  private handleBrokerMessage(topic: string, payload: string, retained: boolean): void {
    const printerId = this.bridgeReportTopics.get(topic);
    if (printerId) {
      this.handlePrinterReport(printerId, payload, retained);
      return;
    }
    const availabilityPrinterId = this.bridgeAvailabilityTopics.get(topic);
    if (availabilityPrinterId) {
      const value = payload.trim().toLowerCase();
      if (value === "online" || value === "offline") {
        this.setPrinterAvailability(availabilityPrinterId, value, retained);
      } else {
        console.warn(`Ignoring unexpected printer availability from ${topic}: ${payload.trim()}`);
      }
      return;
    }

    const value = payload.trim().toUpperCase();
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
      this.callbacks.onOpenHouse(value, retained);
    }
  }

  private handlePrinterReport(printerId: string, payload: string, retained: boolean): void {
    try {
      const report = JSON.parse(payload) as { print?: unknown } | null;
      if (!report || typeof report !== "object" || !report.print || typeof report.print !== "object") return;
      const print = report.print as Record<string, unknown>;
      let status = this.printerStatuses.get(printerId) ?? { availability: null, state: null, remainingMinutes: null };
      let changed = false;
      if (typeof print.gcode_state === "string") {
        status = { ...status, state: print.gcode_state.trim().toUpperCase() || "UNKNOWN" };
        changed = true;
      }
      if (print.mc_remaining_time !== undefined) {
        const minutesText = String(print.mc_remaining_time).trim();
        status = { ...status, remainingMinutes: /^\d+$/.test(minutesText) ? Number(minutesText) : null };
        changed = true;
      }
      if (changed) {
        this.printerStatuses.set(printerId, status);
        this.callbacks.onPrinterStatus(printerId, status, retained);
      }
    } catch (error) {
      console.warn(`Ignoring invalid printer report for ${printerId}:`, error);
    }
  }

  private setPrinterAvailability(printerId: string, availability: "online" | "offline", retained: boolean): void {
    const previous = this.printerStatuses.get(printerId) ?? { availability: null, state: null, remainingMinutes: null };
    if (previous.availability === availability) return;
    const status: PrinterStatus = { availability, state: null, remainingMinutes: null };
    this.printerStatuses.set(printerId, status);
    this.callbacks.onPrinterAvailability(printerId, availability, retained);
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
    for (const client of this.directClients.values()) client.end();
  }
}
