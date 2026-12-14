import "dotenv/config";
import { loadPrinterConfigs, type PrinterConfig } from "./printer-config.js";

export interface AppConfig {
  discordToken: string;
  developerUserId: string;
  occupancyButtonEnabled: boolean;
  openHouseButtonEnabled: boolean;
  deleteMessageWhenEmpty: boolean;
  mqttUrl: string;
  mqttUsername: string | undefined;
  mqttPassword: string | undefined;
  topicPrefix: string;
  printerConfigDir: string;
  printers: PrinterConfig[];
  migrationPrinterId: string;
  occupiedText: string;
  emptyText: string;
  offlineText: string;
  unknownText: string;
  messageOccupiedText: string;
  messageEmptyText: string;
  messageOfflineText: string;
  messageUnknownText: string;
  openHouseAnnouncementText: string;
  openHouseEndedText: string;
  occupiedColor: string;
  emptyColor: string;
  pendingColor: string;
  openHousePendingColor: string;
  openHouseColor: string;
  stateFile: string;
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function colorEnv(name: string, fallback: string): string {
  const value = (process.env[name] ?? fallback).trim().replace(/^#/, "");
  if (!/^(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(value)) {
    throw new Error(`${name} must be a 3- or 6-digit hex color`);
  }
  return value.toUpperCase();
}

const printerConfigDir = "./data/printers";
const printers = loadPrinterConfigs(printerConfigDir);

export const config: AppConfig = {
  discordToken: requiredEnv("DISCORD_TOKEN"),
  developerUserId: process.env.DISCORD_DEVELOPER_USER_ID?.trim() || "142658468342530048",
  occupancyButtonEnabled: process.env.ENABLE_OCCUPANCY_BUTTON?.trim().toLowerCase() !== "false",
  openHouseButtonEnabled: process.env.ENABLE_OPENHOUSE_BUTTON?.trim().toLowerCase() !== "false",
  deleteMessageWhenEmpty: process.env.DELETE_STATUS_MESSAGE_WHEN_EMPTY?.trim().toLowerCase() === "true",
  mqttUrl: process.env.MQTT_URL?.trim() || "mqtts://mqtt.koodaa.net:8883",
  mqttUsername: process.env.MQTT_USERNAME,
  mqttPassword: process.env.MQTT_PASSWORD,
  topicPrefix: (process.env.MQTT_TOPIC_PREFIX?.trim() || "sjkhacklab/esp8266").replace(/\/+$/, ""),
  printerConfigDir,
  printers,
  migrationPrinterId: printers[0]?.id ?? "default",
  occupiedText: process.env.PRESENCE_OCCUPIED_TEXT?.trim() || "Hacklab occupied",
  emptyText: process.env.PRESENCE_EMPTY_TEXT?.trim() || "Hacklab empty",
  offlineText: process.env.PRESENCE_OFFLINE_TEXT?.trim() || "Hacklab status unavailable",
  unknownText: process.env.PRESENCE_UNKNOWN_TEXT?.trim() || "Waiting for hacklab status",
  messageOccupiedText: process.env.MESSAGE_OCCUPIED_TEXT?.trim() || "🟢 **Hacklab is occupied**",
  messageEmptyText: process.env.MESSAGE_EMPTY_TEXT?.trim() || "⚫ **Hacklab is empty**",
  messageOfflineText: process.env.MESSAGE_OFFLINE_TEXT?.trim() || "🟡 **Hacklab status unavailable** — ESP8266 is offline.",
  messageUnknownText: process.env.MESSAGE_UNKNOWN_TEXT?.trim() || "⚪ **Hacklab status unknown** — waiting for the ESP8266.",
  openHouseAnnouncementText: process.env.MESSAGE_OPENHOUSE_TEXT?.trim() || "🏠 **Makerspace Open Doors is now underway!**",
  openHouseEndedText: process.env.MESSAGE_OPENHOUSE_ENDED_TEXT?.trim() || "🔒 Open house has ended.",
  occupiedColor: colorEnv("LED_COLOR_OCCUPIED", "0F0"),
  emptyColor: colorEnv("LED_COLOR_EMPTY", "F00"),
  pendingColor: colorEnv("LED_COLOR_PENDING", "FF0"),
  openHousePendingColor: colorEnv("LED_COLOR_OPENHOUSE_PENDING", "FF0"),
  openHouseColor: colorEnv("LED_COLOR_OPENHOUSE", "FFF"),
  stateFile: "./data/occupancy.json",
};
