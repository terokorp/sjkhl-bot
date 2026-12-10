import { config } from "./config.js";
import { DiscordService } from "./discord-service.js";
import { MqttService } from "./mqtt-service.js";
import { StateStore } from "./state-store.js";
import type { DeviceStatus, Occupancy, StatusSnapshot } from "./types.js";

const stateStore = new StateStore(config.stateFile);
const savedState = stateStore.load();

let occupancy: Occupancy = savedState.occupancy;
let occupancySince = savedState.occupancySince;
let deviceStatus: DeviceStatus = null;

function getStatus(): StatusSnapshot {
  return { occupancy, occupancySince, deviceStatus };
}

const discordService = new DiscordService(config, stateStore);

let mqttService: MqttService | null = null;
mqttService = new MqttService(config, {
  onDeviceStatus(status) {
    deviceStatus = status;
    discordService.setStatus(getStatus());
  },
  onOccupancy(state) {
    if (occupancy !== state) {
      occupancy = state;
      occupancySince = state === "ON" ? Date.now() : null;
      stateStore.saveOccupancy(occupancy, occupancySince);
    } else if (state === "ON" && occupancySince === null) {
      occupancySince = Date.now();
      stateStore.saveOccupancy(occupancy, occupancySince);
    }

    if (deviceStatus === "online") mqttService?.publishLedResponse(state);
    discordService.setStatus(getStatus());
  },
  onOpenHouse() {
    discordService.announceOpenHouse();
  },
});

discordService.start();
mqttService.start();

const timer = setInterval(() => discordService.setStatus(getStatus()), 60_000);

function shutdown(): void {
  clearInterval(timer);
  console.info("Shutting down...");
  mqttService?.close();
  discordService.close();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
