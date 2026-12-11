import { config } from "./config.js";
import { DiscordService } from "./discord-service.js";
import { MqttService } from "./mqtt-service.js";
import { StateStore } from "./state-store.js";
import type { DeviceStatus, Occupancy, StatusSnapshot, TimingSettings } from "./types.js";

const stateStore = new StateStore(config.stateFile);
const savedState = stateStore.load();

let occupancy: Occupancy = config.occupancyButtonEnabled ? savedState.occupancy : null;
let occupancySince = config.occupancyButtonEnabled ? savedState.occupancySince : null;
let deviceStatus: DeviceStatus = null;
let printerState: string | null = null;
let pendingOccupancy: Exclude<Occupancy, null> | null = null;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;
let cooldownTimer: ReturnType<typeof setTimeout> | null = null;
let openHouseState: Exclude<Occupancy, null> | null = null;
let pendingOpenHouseState: Exclude<Occupancy, null> | null = null;
let openHouseTimer: ReturnType<typeof setTimeout> | null = null;

let timingSettings: TimingSettings = stateStore.getTimingSettings();

function getStatus(): StatusSnapshot {
  return { occupancy, openHouse: openHouseState, occupancySince, deviceStatus };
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
  if (openHouseTimer) {
    clearTimeout(openHouseTimer);
    openHouseTimer = setTimeout(settlePendingOpenHouse, timingSettings.announcementDelaySeconds * 1_000);
  }
});

let mqttService: MqttService | null = null;
mqttService = new MqttService(config, {
  onDeviceStatus(status) {
    deviceStatus = status;
    refreshLed();
    discordService.setStatus(getStatus());
  },
  onOccupancy(state, retained) {
    if (!config.occupancyButtonEnabled) return;
    if (retained) {
      // The retained value initializes the bot after a restart; it is not a
      // fresh button press and should not be delayed.
      applyOccupancy(state);
      refreshLed();
      discordService.setStatus(getStatus());
      return;
    }

    if (state === occupancy) {
      pendingOccupancy = null;
      if (pendingTimer) clearTimeout(pendingTimer);
      pendingTimer = null;
      refreshLed();
      return;
    }

    pendingOccupancy = state;
    refreshLed();

    if (cooldownTimer) return;
    if (pendingTimer) clearTimeout(pendingTimer);
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      commitPendingOccupancy();
    }, timingSettings.announcementDelaySeconds * 1_000);
  },
  onOpenHouse(state, retained) {
    if (!config.openHouseButtonEnabled) return;
    if (retained) {
      openHouseState = state;
      pendingOpenHouseState = null;
      if (openHouseTimer) clearTimeout(openHouseTimer);
      openHouseTimer = null;
      refreshLed();
      discordService.setStatus(getStatus());
      return;
    }

    if (state === openHouseState) {
      pendingOpenHouseState = null;
      if (openHouseTimer) clearTimeout(openHouseTimer);
      openHouseTimer = null;
      refreshLed();
      return;
    }

    pendingOpenHouseState = state;
    refreshLed();
    if (openHouseTimer) clearTimeout(openHouseTimer);
    openHouseTimer = setTimeout(settlePendingOpenHouse, timingSettings.announcementDelaySeconds * 1_000);
  },
  onPrinterStatus(status, retained) {
    const completed = !retained && printerState === "RUNNING" && status.state === "FINISH";
    printerState = status.state;
    discordService.setPrinterStatus(status, completed);
  },
  onPrinterAvailability(availability) {
    discordService.setPrinterAvailability(availability);
  },
});

function settlePendingOpenHouse(): void {
  openHouseTimer = null;
  const settledState = pendingOpenHouseState;
  pendingOpenHouseState = null;
  if (settledState === null) return;
  openHouseState = settledState;
  refreshLed();
  discordService.setStatus(getStatus());
  if (settledState === "ON") discordService.announceOpenHouse();
  else discordService.closeOpenHouseAnnouncements();
}

function refreshLed(): void {
  if (deviceStatus !== "online") return;
  if (config.openHouseButtonEnabled && pendingOpenHouseState !== null) {
    mqttService?.publishOpenHousePendingLed();
  } else if (config.openHouseButtonEnabled && openHouseState === "ON") {
    mqttService?.publishOpenHouseLed();
  } else if (config.occupancyButtonEnabled && pendingOccupancy !== null && !cooldownTimer) {
    mqttService?.publishPendingLed();
  } else {
    const ledState = config.occupancyButtonEnabled
      ? cooldownTimer && pendingOccupancy !== null ? pendingOccupancy : occupancy
      : null;
    if (ledState !== null) mqttService?.publishLedResponse(ledState);
  }
}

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
    refreshLed();
    discordService.setStatus(getStatus());
    return;
  }

  applyOccupancy(state);
  refreshLed();
  discordService.setStatus(getStatus());
  cooldownTimer = setTimeout(() => {
    cooldownTimer = null;
    if (pendingOccupancy !== null && pendingOccupancy !== occupancy) {
      // Apply the final switch position as soon as cooldown ends.
      commitPendingOccupancy();
    } else {
      pendingOccupancy = null;
      refreshLed();
    }
  }, timingSettings.announcementCooldownSeconds * 1_000);
}

discordService.start();
mqttService.start();

const timer = setInterval(() => discordService.setStatus(getStatus()), 60_000);

let shuttingDown = false;
async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(timer);
  if (pendingTimer) clearTimeout(pendingTimer);
  if (cooldownTimer) clearTimeout(cooldownTimer);
  if (openHouseTimer) clearTimeout(openHouseTimer);
  console.info("Shutting down...");
  mqttService?.close();
  await discordService.cleanupMessagesOnShutdown();
  discordService.close();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
