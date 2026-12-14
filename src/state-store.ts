import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { GuildSettings, Occupancy, TimingSettings } from "./types.js";

const DEFAULT_TIMING_SETTINGS: TimingSettings = {
  announcementDelaySeconds: 10,
  announcementCooldownSeconds: 60,
};

export interface SavedState {
  occupancy: Occupancy;
  occupancySince: number | null;
}

export class StateStore {
  private occupancy: Occupancy = null;
  private occupancySince: number | null = null;
  private guilds: Record<string, GuildSettings> = {};
  private timingSettings: TimingSettings = { ...DEFAULT_TIMING_SETTINGS };

  constructor(private readonly filePath: string, private readonly migrationPrinterId = "default") {}

  load(): SavedState {
    try {
      const saved = JSON.parse(readFileSync(this.filePath, "utf8")) as {
        occupancy?: unknown;
        occupancySince?: unknown;
        guilds?: unknown;
        timingSettings?: unknown;
      };

      this.occupancy = saved.occupancy === "ON" || saved.occupancy === "OFF"
        ? saved.occupancy
        : null;
      this.occupancySince = this.occupancy === "ON" && typeof saved.occupancySince === "number"
        ? saved.occupancySince
        : null;
      if (saved.guilds && typeof saved.guilds === "object" && !Array.isArray(saved.guilds)) {
        for (const [guildId, value] of Object.entries(saved.guilds)) {
          if (!value || typeof value !== "object") continue;
          const settings = value as Partial<GuildSettings>;
          this.guilds[guildId] = {
            channelId: typeof settings.channelId === "string" ? settings.channelId : null,
            messageId: typeof settings.messageId === "string" ? settings.messageId : null,
            openHouseChannelId: typeof settings.openHouseChannelId === "string" ? settings.openHouseChannelId : null,
            openHouseMessageId: typeof settings.openHouseMessageId === "string" ? settings.openHouseMessageId : null,
            openHouseMessageAt: typeof settings.openHouseMessageAt === "number" ? settings.openHouseMessageAt : null,
            allowedRoleIds: Array.isArray(settings.allowedRoleIds)
              ? settings.allowedRoleIds.filter((roleId): roleId is string => typeof roleId === "string")
              : [],
            printerSubscribers: this.loadPrinterSubscribers(settings.printerSubscribers),
          };
        }
      }
      if (saved.timingSettings && typeof saved.timingSettings === "object") {
        const timing = saved.timingSettings as Partial<TimingSettings>;
        if (Number.isInteger(timing.announcementDelaySeconds) && timing.announcementDelaySeconds! >= 0 && timing.announcementDelaySeconds! <= 300) {
          this.timingSettings.announcementDelaySeconds = timing.announcementDelaySeconds!;
        }
        if (Number.isInteger(timing.announcementCooldownSeconds) && timing.announcementCooldownSeconds! >= 0 && timing.announcementCooldownSeconds! <= 3600) {
          this.timingSettings.announcementCooldownSeconds = timing.announcementCooldownSeconds!;
        }
      }
    } catch {
      // A missing file is normal on first run. MQTT retained state initializes occupancy.
    }
    return { occupancy: this.occupancy, occupancySince: this.occupancySince };
  }

  saveOccupancy(occupancy: Occupancy, occupancySince: number | null): void {
    this.occupancy = occupancy;
    this.occupancySince = occupancySince;
    this.flush();
  }

  getGuildSettings(guildId: string): GuildSettings {
    return this.guilds[guildId] ?? { channelId: null, messageId: null, openHouseChannelId: null, openHouseMessageId: null, openHouseMessageAt: null, allowedRoleIds: [], printerSubscribers: {} };
  }

  getConfiguredGuildIds(): string[] {
    return Object.entries(this.guilds)
      .filter(([, settings]) => settings.channelId !== null || settings.openHouseChannelId !== null)
      .map(([guildId]) => guildId);
  }

  getGuildIds(): string[] {
    return Object.keys(this.guilds);
  }

  saveGuildSettings(guildId: string, settings: GuildSettings): void {
    this.guilds[guildId] = settings;
    this.flush();
  }

  getTimingSettings(): TimingSettings {
    return { ...this.timingSettings };
  }

  saveTimingSettings(settings: TimingSettings): void {
    this.timingSettings = { ...settings };
    this.flush();
  }

  private flush(): void {
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      const temporaryFile = `${this.filePath}.tmp`;
      writeFileSync(temporaryFile, JSON.stringify({
        occupancy: this.occupancy,
        occupancySince: this.occupancySince,
        guilds: this.guilds,
        timingSettings: this.timingSettings,
      }));
      renameSync(temporaryFile, this.filePath);
    } catch (error) {
      console.error("Could not save bot state:", error);
    }
  }

  private loadPrinterSubscribers(value: unknown): Record<string, Record<string, string>> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const entries = Object.entries(value);
    if (entries.every(([, channelId]) => typeof channelId === "string")) {
      // Upgrade the previous single-printer user -> channel mapping.
      return { [this.migrationPrinterId]: Object.fromEntries(entries) as Record<string, string> };
    }
    const subscribers: Record<string, Record<string, string>> = {};
    for (const [printerId, users] of entries) {
      if (!users || typeof users !== "object" || Array.isArray(users)) continue;
      subscribers[printerId] = Object.fromEntries(
        Object.entries(users).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      );
    }
    return subscribers;
  }
}
