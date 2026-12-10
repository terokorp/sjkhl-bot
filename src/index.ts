import { config } from "./config.js";
import { DiscordService } from "./discord-service.js";
import { MqttService } from "./mqtt-service.js";
import { StateStore } from "./state-store.js";
import type { DeviceStatus, Occupancy, StatusSnapshot, TimingSettings } from "./types.js";

const stateStore = new StateStore(config.stateFile);
const savedState = stateStore.load();

let occupancy: Occupancy = savedState.occupancy;
let occupancySince = savedState.occupancySince;
let deviceStatus: DeviceStatus = null;
let pendingOccupancy: Exclude<Occupancy, null> | null = null;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;
let cooldownTimer: ReturnType<typeof setTimeout> | null = null;

let timingSettings: TimingSettings = stateStore.getTimingSettings();

function getStatus(): StatusSnapshot {
  return { occupancy, occupancySince, deviceStatus };
}

const discordService = new DiscordService(config, stateStore, (settings) => {
  timingSettings = settings;
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      commitPendingOccupancy();
    }, timingSettings.announcementDelaySeconds * 1_000);
  }
});

let mqttService: MqttService | null = null;
mqttService = new MqttService(config, {
  onDeviceStatus(status) {
    deviceStatus = status;
    discordService.setStatus(getStatus());
  },
  onOccupancy(state, retained) {
    if (retained) {
      // The retained value initializes the bot after a restart; it is not a
      // fresh button press and should not be delayed.
      applyOccupancy(state);
      if (deviceStatus === "online") mqttService?.publishLedResponse(state);
      discordService.setStatus(getStatus());
      return;
    }

    pendingOccupancy = state;
    if (deviceStatus === "online") {
      if (cooldownTimer) mqttService?.publishLedResponse(state);
      else mqttService?.publishPendingLed();
    }

    if (cooldownTimer) return;
    if (pendingTimer) clearTimeout(pendingTimer);
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      commitPendingOccupancy();
    }, timingSettings.announcementDelaySeconds * 1_000);
  },
  onOpenHouse() {
    discordService.announceOpenHouse();
  },
});

function applyOccupancy(state: Exclude<Occupancy, null>): void {
  if (occupancy !== state) {
    occupancy = state;
    occupancySince = state === "ON" ? Date.now() : null;
    stateStore.saveOccupancy(occupancy, occupancySince);
  } else if (state === "ON" && occupancySince === null) {
    occupancySince = Date.now();
    stateStore.saveOccupancy(occupancy, occupancySince);
  }
}

function commitPendingOccupancy(): void {
  const state = pendingOccupancy;
  pendingOccupancy = null;
  if (!state || state === occupancy) {
    if (state && deviceStatus === "online") mqttService?.publishLedResponse(state);
    discordService.setStatus(getStatus());
    return;
  }

  applyOccupancy(state);
  if (deviceStatus === "online") mqttService?.publishLedResponse(state);
  discordService.setStatus(getStatus());
  cooldownTimer = setTimeout(() => {
    cooldownTimer = null;
    if (pendingOccupancy !== null && pendingOccupancy !== occupancy) {
      // Apply the final switch position as soon as cooldown ends.
      commitPendingOccupancy();
    } else {
      pendingOccupancy = null;
    }
  }, timingSettings.announcementCooldownSeconds * 1_000);
}

discordService.start();
mqttService.start();

const timer = setInterval(() => discordService.setStatus(getStatus()), 60_000);

function shutdown(): void {
  clearInterval(timer);
  if (pendingTimer) clearTimeout(pendingTimer);
  if (cooldownTimer) clearTimeout(cooldownTimer);
  console.info("Shutting down...");
  mqttService?.close();
  discordService.close();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
