import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { GuildSettings, Occupancy } from "./types.js";

export interface SavedState {
  occupancy: Occupancy;
  occupancySince: number | null;
}

export class StateStore {
  private occupancy: Occupancy = null;
  private occupancySince: number | null = null;
  private guilds: Record<string, GuildSettings> = {};

  constructor(private readonly filePath: string) {}

  load(): SavedState {
    try {
      const saved = JSON.parse(readFileSync(this.filePath, "utf8")) as {
        occupancy?: unknown;
        occupancySince?: unknown;
        guilds?: unknown;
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
            allowedRoleIds: Array.isArray(settings.allowedRoleIds)
              ? settings.allowedRoleIds.filter((roleId): roleId is string => typeof roleId === "string")
              : [],
          };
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
    return this.guilds[guildId] ?? { channelId: null, messageId: null, openHouseChannelId: null, allowedRoleIds: [] };
  }

  getConfiguredGuildIds(): string[] {
    return Object.entries(this.guilds)
      .filter(([, settings]) => settings.channelId !== null || settings.openHouseChannelId !== null)
      .map(([guildId]) => guildId);
  }

  saveGuildSettings(guildId: string, settings: GuildSettings): void {
    this.guilds[guildId] = settings;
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
      }));
      renameSync(temporaryFile, this.filePath);
    } catch (error) {
      console.error("Could not save bot state:", error);
    }
  }
}
