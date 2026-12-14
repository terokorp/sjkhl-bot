import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface DirectPrinterConfig {
  enabled: boolean;
  id: string;
  name: string;
  connection: "direct";
  host: string;
  serial: string;
  accessCode: string;
}

export interface BridgePrinterConfig {
  enabled: boolean;
  id: string;
  name: string;
  connection: "bridge";
  topic: string;
}

export type PrinterConfig = DirectPrinterConfig | BridgePrinterConfig;

function requiredString(value: unknown, field: string, filePath: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${filePath}: ${field} must be a non-empty string`);
  }
  return value.trim();
}

function parsePrinterConfig(filePath: string): PrinterConfig {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    throw new Error(`Could not read printer config ${filePath}: ${String(error)}`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${filePath}: expected a JSON object`);
  }

  const raw = value as Record<string, unknown>;
  const id = requiredString(raw.id, "id", filePath);
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) {
    throw new Error(`${filePath}: id must use 1–32 lowercase letters, digits, hyphens, or underscores`);
  }
  const name = requiredString(raw.name, "name", filePath);
  const enabled = raw.enabled === undefined ? true : raw.enabled;
  if (typeof enabled !== "boolean") throw new Error(`${filePath}: enabled must be a boolean`);
  const hasDirectFields = [raw.host, raw.serial, raw.accessCode].every(
    (field) => typeof field === "string" && field.trim().length > 0,
  );
  const hasTopic = typeof raw.topic === "string" && raw.topic.trim().length > 0;
  const connection = raw.connection === undefined ? (hasDirectFields ? "direct" : hasTopic ? "bridge" : undefined) : raw.connection;
  if (connection === "direct") {
    return {
      enabled,
      id,
      name,
      connection: "direct",
      host: requiredString(raw.host, "host", filePath),
      serial: requiredString(raw.serial, "serial", filePath),
      accessCode: requiredString(raw.accessCode, "accessCode", filePath),
    };
  }
  if (connection === "bridge") {
    const topic = requiredString(raw.topic, "topic", filePath).replace(/\/+$/, "");
    if (!topic || topic.startsWith("/") || /[+#]/.test(topic)) throw new Error(`${filePath}: topic must be an MQTT topic without wildcards or a leading slash`);
    return { enabled, id, name, connection: "bridge", topic };
  }
  if (raw.connection !== undefined) throw new Error(`${filePath}: connection must be "direct" or "bridge"`);
  throw new Error(`${filePath}: provide all of host, serial, and accessCode for direct mode, or topic for bridge mode`);
}

export function loadPrinterConfigs(directory: string): PrinterConfig[] {
  let files: string[];
  try {
    files = readdirSync(directory).filter((file) => file.toLowerCase().endsWith(".json")).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error(`Could not list printer config directory ${directory}: ${String(error)}`);
    }
    files = [];
  }

  const printers = files.map((file) => parsePrinterConfig(join(directory, file)));
  if (printers.length > 25) throw new Error(`${directory}: at most 25 printer configs are supported`);

  const ids = new Set<string>();
  const topics = new Set<string>();
  for (const printer of printers) {
    if (ids.has(printer.id)) throw new Error(`${directory}: duplicate printer id "${printer.id}"`);
    ids.add(printer.id);
    if (printer.connection === "bridge") {
      for (const topic of [printer.topic, `${printer.topic}/status`]) {
        if (topics.has(topic)) throw new Error(`${directory}: bridge topics collide at "${topic}"`);
        topics.add(topic);
      }
    }
  }
  return printers.filter((printer) => printer.enabled);
}
