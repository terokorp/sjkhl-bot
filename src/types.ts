export type Occupancy = "ON" | "OFF" | null;
export type DeviceStatus = "online" | "offline" | null;

export interface StatusSnapshot {
  occupancy: Occupancy;
  openHouse: Occupancy;
  deviceStatus: DeviceStatus;
  occupancySince: number | null;
}

export interface PrinterStatus {
  availability: "online" | "offline" | null;
  state: string | null;
  remainingMinutes: number | null;
}

export interface GuildSettings {
  channelId: string | null;
  messageId: string | null;
  openHouseChannelId: string | null;
  openHouseMessageId: string | null;
  openHouseMessageAt: number | null;
  allowedRoleIds: string[];
  printerSubscribers: Record<string, Record<string, string>>;
}

export interface TimingSettings {
  announcementDelaySeconds: number;
  announcementCooldownSeconds: number;
}
