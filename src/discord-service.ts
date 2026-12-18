import {
  ActivityType,
  ApplicationIntegrationType,
  BaseGuildTextChannel,
  ChannelType,
  Client,
  Events,
  GatewayIntentBits,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type AutocompleteInteraction,
  type Message,
} from "discord.js";
import type { AppConfig } from "./config.js";
import type { PrinterConfig } from "./printer-config.js";
import { StateStore } from "./state-store.js";
import type { GuildSettings, PrinterStatus, StatusSnapshot, TimingSettings } from "./types.js";

type PresenceStatus = "online" | "idle";
interface GuildMessageState {
  channelId: string;
  channel: BaseGuildTextChannel;
  message: Message | null;
  lastContent: string;
}

function buildHacklabCommand(printerRequired: boolean, includePrinterCommands: boolean) {
  const command = new SlashCommandBuilder()
  .setName("hacklab")
  .setDescription("View and configure the hacklab status")
  .setDefaultMemberPermissions(null)
  .setContexts(InteractionContextType.Guild)
  .setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
  .addSubcommandGroup((group) => group
    .setName("timing")
    .setDescription("Configure the switch announcement delay and cooldown")
    .addSubcommand((subcommand) => subcommand
      .setName("show")
      .setDescription("Show the current switch timings"))
    .addSubcommand((subcommand) => subcommand
      .setName("set")
      .setDescription("Set the switch delay and cooldown in seconds")
      .addIntegerOption((option) => option
        .setName("delay")
        .setDescription("Stable time before occupancy updates (0–300 seconds)")
        .setMinValue(0)
        .setMaxValue(300)
        .setRequired(true))
      .addIntegerOption((option) => option
        .setName("cooldown")
        .setDescription("Time before another occupancy update (0–3600 seconds)")
        .setMinValue(0)
        .setMaxValue(3600)
        .setRequired(true))))
  .addSubcommandGroup((group) => group
    .setName("channel")
    .setDescription("Configure the server status message")
    .addSubcommand((subcommand) => subcommand
      .setName("set")
      .setDescription("Choose the channel for the hacklab status message")
      .addChannelOption((option) => option
        .setName("channel")
        .setDescription("Text channel where the bot should post the status")
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        .setRequired(true)))
    .addSubcommand((subcommand) => subcommand
      .setName("clear")
      .setDescription("Stop posting a status message in this server")))
  .addSubcommandGroup((group) => group
    .setName("access")
    .setDescription("Grant or revoke a role's access to hacklab commands")
    .addSubcommand((subcommand) => subcommand
      .setName("grant")
      .setDescription("Allow a role to use hacklab commands")
      .addRoleOption((option) => option
        .setName("role")
        .setDescription("Role to grant access to")
        .setRequired(true)))
    .addSubcommand((subcommand) => subcommand
      .setName("revoke")
      .setDescription("Remove a role's hacklab command access")
      .addRoleOption((option) => option
        .setName("role")
        .setDescription("Role to revoke access from")
        .setRequired(true))))
  .addSubcommandGroup((group) => group
    .setName("openhouse")
    .setDescription("Configure open house announcements")
    .addSubcommand((subcommand) => subcommand
      .setName("set")
      .setDescription("Choose where D7 open house announcements are posted")
      .addChannelOption((option) => option
        .setName("channel")
        .setDescription("Text channel where open house announcements should be posted")
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        .setRequired(true)))
    .addSubcommand((subcommand) => subcommand
      .setName("clear")
      .setDescription("Disable open house announcements for this server")))
  .addSubcommandGroup((group) => group
    .setName("status")
    .setDescription("View the current hacklab state")
    .addSubcommand((subcommand) => subcommand
      .setName("show")
      .setDescription("Show occupancy and how long it has been occupied")))
  .addSubcommand((subcommand) => subcommand
    .setName("empty")
    .setDescription("Set occupancy to off when the physical switch was left on"));

  if (includePrinterCommands) {
    command.addSubcommandGroup((group) => group
    .setName("printer")
    .setDescription("Check the 3D printer and manage completion notifications")
    .addSubcommand((subcommand) => subcommand
      .setName("status")
      .setDescription("Show whether a printer is printing and its estimated time left")
      .addStringOption((option) => option
        .setName("printer")
        .setDescription("Printer to check")
        .setAutocomplete(true)
        .setRequired(printerRequired)))
    .addSubcommand((subcommand) => subcommand
      .setName("notify")
      .setDescription("Get pinged here when a print completes once")
      .addStringOption((option) => option
        .setName("printer")
        .setDescription("Printer to watch")
        .setAutocomplete(true)
        .setRequired(printerRequired))));
  }
  return command;
}

export class DiscordService {
  private readonly client = new Client({ intents: [GatewayIntentBits.Guilds] });
  private status: StatusSnapshot = { occupancy: null, openHouse: null, deviceStatus: null, occupancySince: null };
  private readonly printerStatuses = new Map<string, PrinterStatus>();
  private readonly guildMessages = new Map<string, GuildMessageState>();
  private readonly channelUpdates = new Map<string, Promise<void>>();
  private readonly openHouseCleanupTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private ready = false;
  private lastPresenceName = "";
  private lastPresenceStatus: PresenceStatus | null = null;

  constructor(
    private readonly config: AppConfig,
    private readonly stateStore: StateStore,
    private readonly onTimingSettingsChanged: (settings: TimingSettings) => void,
    private readonly printers: PrinterConfig[],
    private readonly onOccupancyOffRequested: () => void,
  ) {
    for (const printer of printers) this.printerStatuses.set(printer.id, { availability: null, state: null, remainingMinutes: null });
    this.client.once(Events.ClientReady, (readyClient) => {
      void this.onReady(readyClient.user.tag);
    });
    this.client.on(Events.InteractionCreate, (interaction) => {
      if (interaction.isChatInputCommand() && interaction.commandName === "hacklab") {
        void this.handleCommand(interaction);
      } else if (interaction.isAutocomplete() && interaction.commandName === "hacklab") {
        void this.handleAutocomplete(interaction);
      }
    });
    this.client.on(Events.Error, (error) => console.error("Discord client error:", error));
  }

  start(): void {
    void this.client.login(this.config.discordToken).catch((error: unknown) => {
      console.error("Discord login failed:", error);
    });
  }

  setStatus(status: StatusSnapshot): void {
    this.status = status;
    if (!this.ready) return;
    this.updatePresence();
    for (const guildId of this.stateStore.getConfiguredGuildIds()) this.queueGuildUpdate(guildId);
  }

  setPrinterStatus(printerId: string, status: PrinterStatus, completed: boolean): void {
    this.printerStatuses.set(printerId, status);
    if (completed) void this.announcePrintComplete(printerId);
  }

  setPrinterAvailability(printerId: string, availability: "online" | "offline"): void {
    this.printerStatuses.set(printerId, { availability, state: null, remainingMinutes: null });
  }

  close(): void {
    for (const timer of this.openHouseCleanupTimers.values()) clearTimeout(timer);
    this.openHouseCleanupTimers.clear();
    this.client.destroy();
  }

  async cleanupMessagesOnShutdown(): Promise<void> {
    await Promise.allSettled(this.channelUpdates.values());
    for (const guildId of this.stateStore.getGuildIds()) {
      const settings = this.stateStore.getGuildSettings(guildId);
      if (settings.channelId && settings.messageId) {
        try {
          const channel = await this.client.channels.fetch(settings.channelId);
          if (channel instanceof BaseGuildTextChannel) {
            const message = await channel.messages.fetch(settings.messageId);
            await message.delete();
          }
        } catch (error) {
          console.warn(`Could not delete the status message for guild ${guildId} during shutdown:`, error);
        }
      }
      if (settings.openHouseChannelId && settings.openHouseMessageId) {
        await this.deleteOpenHouseAnnouncement(guildId);
      }
      if (settings.messageId) {
        const latestSettings = this.stateStore.getGuildSettings(guildId);
        this.stateStore.saveGuildSettings(guildId, { ...latestSettings, messageId: null });
        this.guildMessages.delete(guildId);
      }
    }
  }

  private async onReady(username: string): Promise<void> {
    console.info(`Discord bot logged in as ${username}`);
    this.ready = true;
    await this.cleanupExpiredOpenHouseAnnouncements();

    const invitePermissions = (
      PermissionFlagsBits.ViewChannel |
      PermissionFlagsBits.SendMessages |
      PermissionFlagsBits.ReadMessageHistory
    ).toString();
    console.info(`Invite the bot: https://discord.com/oauth2/authorize?client_id=${this.client.application?.id}&scope=bot%20applications.commands&permissions=${invitePermissions}`);

    try {
      await this.client.application?.commands.set([
        buildHacklabCommand(this.printers.length > 1, this.printers.length > 0).toJSON(),
      ]);
      console.info("Registered /hacklab commands");
    } catch (error) {
      console.error("Could not register /hacklab commands:", error);
    }

    this.updatePresence();
    for (const guildId of this.stateStore.getConfiguredGuildIds()) this.queueGuildUpdate(guildId);
  }

  private async handleCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!interaction.inGuild() || !interaction.guild) {
      await interaction.reply({ content: "Use this command in a server.", flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const group = interaction.options.getSubcommandGroup(false);
    const subcommand = interaction.options.getSubcommand(true);
    const guildId = interaction.guild.id;
    const settings = this.stateStore.getGuildSettings(guildId);

    if (group === "access") {
      if (!this.isDeveloper(interaction.user.id) && !this.isServerAdmin(interaction)) {
        await interaction.editReply("Only server admins can grant or revoke access roles.");
        return;
      }
      await this.handleAccessCommand(interaction, settings, subcommand, guildId);
      return;
    }

    if (group === "printer") {
      const selectedPrinterId = interaction.options.getString("printer");
      const printerId = selectedPrinterId ?? (this.printers.length === 1 ? this.printers[0]?.id : undefined);
      await this.handlePrinterCommand(interaction, subcommand, guildId, settings, printerId);
      return;
    }

    if (!(await this.hasOperationalAccess(interaction, settings))) {
      await interaction.editReply("This command is limited to server admins and members with a role granted hacklab access.");
      return;
    }

    if (group === "channel") {
      await this.handleChannelCommand(interaction, settings, subcommand, guildId);
    } else if (group === "openhouse") {
      await this.handleOpenHouseCommand(interaction, settings, subcommand, guildId);
    } else if (group === "status" && subcommand === "show") {
      await interaction.editReply(this.renderStatusSummary());
    } else if (group === null && subcommand === "empty") {
      this.onOccupancyOffRequested();
      await interaction.editReply("Occupancy set to OFF.");
    } else if (group === "timing") {
      if (subcommand === "show") {
        const timing = this.stateStore.getTimingSettings();
        await interaction.editReply(`Switch delay: ${timing.announcementDelaySeconds}s. Cooldown: ${timing.announcementCooldownSeconds}s.`);
      } else {
        const timing = {
          announcementDelaySeconds: interaction.options.getInteger("delay", true),
          announcementCooldownSeconds: interaction.options.getInteger("cooldown", true),
        };
        this.stateStore.saveTimingSettings(timing);
        this.onTimingSettingsChanged(timing);
        await interaction.editReply(`Switch delay set to ${timing.announcementDelaySeconds}s and cooldown to ${timing.announcementCooldownSeconds}s.`);
      }
    }
  }

  private async handlePrinterCommand(
    interaction: ChatInputCommandInteraction,
    subcommand: string,
    guildId: string,
    settings: GuildSettings,
    printerId: string | undefined,
  ): Promise<void> {
    if (this.printers.length === 0) {
      await interaction.editReply("No printers are configured yet.");
      return;
    }
    if (!printerId) {
      await interaction.editReply("Choose a printer to continue.");
      return;
    }
    const printer = this.printers.find((item) => item.id === printerId);
    if (!printer) {
      await interaction.editReply("That printer is no longer configured. Choose a configured printer and try again.");
      return;
    }
    if (subcommand === "status") {
      const status = this.printerStatuses.get(printerId) ?? { availability: null, state: null, remainingMinutes: null };
      const state = status.state;
      console.info(`Printer status requested in guild ${guildId}: printer=${printer.name}, availability=${status.availability ?? "unknown"}, state=${state ?? "unknown"}, remainingMinutes=${status.remainingMinutes ?? "unknown"}`);
      if (status.availability === "offline") {
        await interaction.editReply(`${printer.name} is offline.`);
      } else if (status.availability === null) {
        await interaction.editReply(`${printer.name} availability has not arrived yet.`);
      } else if (!state) {
        await interaction.editReply(`${printer.name} status has not arrived yet.`);
      } else if (state === "RUNNING") {
        const remaining = status.remainingMinutes;
        await interaction.editReply(remaining === null
          ? `${printer.name} is printing; remaining time is not available yet.`
          : `${printer.name} is printing. Estimated time left: ${this.formatDuration(remaining)}.`);
      } else {
        await interaction.editReply(`${printer.name} is not printing (state: ${state.toLowerCase()}).`);
      }
      return;
    }

    const subscribers = { ...settings.printerSubscribers };
    subscribers[printerId] = { ...(subscribers[printerId] ?? {}), [interaction.user.id]: interaction.channelId ?? "" };
    this.stateStore.saveGuildSettings(guildId, { ...settings, printerSubscribers: subscribers });
    await interaction.editReply(`You’ll be pinged once in <#${interaction.channelId}> when ${printer.name} finishes a print. Run /hacklab printer notify again for another print.`);
  }

  private async handleAutocomplete(interaction: AutocompleteInteraction): Promise<void> {
    const focused = interaction.options.getFocused().toLowerCase();
    const choices = this.printers
      .filter((printer) => printer.name.toLowerCase().includes(focused) || printer.id.includes(focused))
      .slice(0, 25)
      .map((printer) => ({ name: `${printer.name} (${printer.id})`.slice(0, 100), value: printer.id }));
    await interaction.respond(choices);
  }

  private async announcePrintComplete(printerId: string): Promise<void> {
    const printer = this.printers.find((item) => item.id === printerId);
    if (!printer) return;
    for (const guildId of this.stateStore.getGuildIds()) {
      const settings = this.stateStore.getGuildSettings(guildId);
      const printerSubscribers = settings.printerSubscribers[printerId] ?? {};
      const byChannel = new Map<string, string[]>();
      for (const [userId, channelId] of Object.entries(printerSubscribers)) {
        const users = byChannel.get(channelId) ?? [];
        users.push(userId);
        byChannel.set(channelId, users);
      }
      if (Object.keys(printerSubscribers).length) {
        // Consume one-shot notifications before sending so reconnects or a
        // repeated completion message cannot ping the same users twice.
        const remainingSubscribers = { ...settings.printerSubscribers };
        delete remainingSubscribers[printerId];
        this.stateStore.saveGuildSettings(guildId, { ...settings, printerSubscribers: remainingSubscribers });
      }
      for (const [channelId, userIds] of byChannel) {
        try {
          const channel = await this.client.channels.fetch(channelId);
          if (channel instanceof BaseGuildTextChannel) {
            await channel.send({ content: `🏁 ${printer.name} print completed! ${userIds.map((id) => `<@${id}>`).join(" ")}`, allowedMentions: { users: userIds } });
          }
        } catch (error) {
          console.error(`Could not announce print completion in channel ${channelId}:`, error);
        }
      }
    }
  }

  private formatDuration(totalMinutes: number): string {
    const days = Math.floor(totalMinutes / 1_440);
    const hours = Math.floor((totalMinutes % 1_440) / 60);
    const minutes = totalMinutes % 60;
    return [days ? `${days}d` : "", hours ? `${hours}h` : "", `${minutes}m`].filter(Boolean).join(" ");
  }

  private async handleOpenHouseCommand(
    interaction: ChatInputCommandInteraction,
    settings: GuildSettings,
    subcommand: string,
    guildId: string,
  ): Promise<void> {
    if (subcommand === "clear") {
      this.stateStore.saveGuildSettings(guildId, { ...settings, openHouseChannelId: null });
      await interaction.editReply("Open house announcements are disabled for this server.");
      return;
    }

    const selectedChannelOption = interaction.options.getChannel("channel", true);
    const guild = interaction.guild!;
    const selectedChannel = await guild.channels.fetch(selectedChannelOption.id);
    if (!selectedChannel || !(selectedChannel instanceof BaseGuildTextChannel)) {
      await interaction.editReply("Choose a server text channel.");
      return;
    }
    const botMember = await guild.members.fetchMe();
    const requiredPermissions = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages];
    if (!selectedChannel.permissionsFor(botMember)?.has(requiredPermissions)) {
      await interaction.editReply("I need View Channel and Send Messages permissions there.");
      return;
    }

    this.stateStore.saveGuildSettings(guildId, { ...settings, openHouseChannelId: selectedChannel.id });
    await interaction.editReply(`D7 open house announcements will be posted in <#${selectedChannel.id}>.`);
  }

  async announceOpenHouse(): Promise<void> {
    for (const guildId of this.stateStore.getConfiguredGuildIds()) {
      const settings = this.stateStore.getGuildSettings(guildId);
      const channelId = settings.openHouseChannelId;
      if (!channelId) continue;
      try {
        const channel = await this.client.channels.fetch(channelId);
        if (!(channel instanceof BaseGuildTextChannel)) {
          console.error(`Configured open house channel ${channelId} is not a text channel`);
          continue;
        }
        const message = await channel.send({ content: this.config.openHouseAnnouncementText });
        this.stateStore.saveGuildSettings(guildId, { ...settings, openHouseMessageId: message.id, openHouseMessageAt: Date.now() });
        this.scheduleOpenHouseCleanup(guildId, Date.now() + 24 * 60 * 60 * 1_000);
      } catch (error) {
        console.error(`Could not announce open house in channel ${channelId}:`, error);
      }
    }
  }

  async closeOpenHouseAnnouncements(): Promise<void> {
    for (const guildId of this.stateStore.getConfiguredGuildIds()) {
      const settings = this.stateStore.getGuildSettings(guildId);
      if (!settings.openHouseChannelId || !settings.openHouseMessageId) continue;
      try {
        const channel = await this.client.channels.fetch(settings.openHouseChannelId);
        if (!(channel instanceof BaseGuildTextChannel)) continue;
        const message = await channel.messages.fetch(settings.openHouseMessageId);
        if (message.content.endsWith(this.config.openHouseEndedText)) continue;
        await message.edit({ content: `${message.content}\n\n${this.config.openHouseEndedText}` });
      } catch (error) {
        console.warn(`Could not update the closed open house announcement for guild ${guildId}:`, error);
      }
    }
  }

  private async cleanupExpiredOpenHouseAnnouncements(): Promise<void> {
    for (const guildId of this.stateStore.getGuildIds()) {
      const settings = this.stateStore.getGuildSettings(guildId);
      if (settings.openHouseMessageId && settings.openHouseMessageAt !== null) {
        this.scheduleOpenHouseCleanup(guildId, settings.openHouseMessageAt + 24 * 60 * 60 * 1_000);
      }
    }
  }

  private scheduleOpenHouseCleanup(guildId: string, expiresAt: number): void {
    const previous = this.openHouseCleanupTimers.get(guildId);
    if (previous) clearTimeout(previous);
    const delay = Math.max(0, expiresAt - Date.now());
    this.openHouseCleanupTimers.set(guildId, setTimeout(() => {
      this.openHouseCleanupTimers.delete(guildId);
      void this.deleteOpenHouseAnnouncement(guildId);
    }, delay));
  }

  private async deleteOpenHouseAnnouncement(guildId: string): Promise<void> {
    const settings = this.stateStore.getGuildSettings(guildId);
    if (!settings.openHouseChannelId || !settings.openHouseMessageId) return;
    try {
      const channel = await this.client.channels.fetch(settings.openHouseChannelId);
      if (channel instanceof BaseGuildTextChannel) {
        const message = await channel.messages.fetch(settings.openHouseMessageId);
        await message.delete();
      }
    } catch (error) {
      console.warn(`Could not delete the expired open house announcement for guild ${guildId}:`, error);
    } finally {
      this.stateStore.saveGuildSettings(guildId, { ...settings, openHouseMessageId: null, openHouseMessageAt: null });
    }
  }

  private async handleAccessCommand(
    interaction: ChatInputCommandInteraction,
    settings: GuildSettings,
    subcommand: string,
    guildId: string,
  ): Promise<void> {
    const role = interaction.options.getRole("role", true);
    if (role.id === guildId) {
      await interaction.editReply("The @everyone role cannot be granted hacklab access.");
      return;
    }

    const roleIds = new Set(settings.allowedRoleIds);
    if (subcommand === "grant") {
      roleIds.add(role.id);
      this.stateStore.saveGuildSettings(guildId, { ...settings, allowedRoleIds: [...roleIds] });
      await interaction.editReply(`Granted hacklab command access to ${role}.`);
    } else {
      roleIds.delete(role.id);
      this.stateStore.saveGuildSettings(guildId, { ...settings, allowedRoleIds: [...roleIds] });
      await interaction.editReply(`Revoked hacklab command access from ${role}.`);
    }
  }

  private async handleChannelCommand(
    interaction: ChatInputCommandInteraction,
    settings: GuildSettings,
    subcommand: string,
    guildId: string,
  ): Promise<void> {
    if (subcommand === "clear") {
      await this.deleteGuildMessage(guildId, settings);
      this.stateStore.saveGuildSettings(guildId, {
        ...settings,
        channelId: null,
        messageId: null,
      });
      this.guildMessages.delete(guildId);
      await interaction.editReply("The hacklab status message is disabled for this server.");
      return;
    }

    const selectedChannelOption = interaction.options.getChannel("channel", true);
    const guild = interaction.guild!;
    const selectedChannel = await guild.channels.fetch(selectedChannelOption.id);
    if (!selectedChannel || !(selectedChannel instanceof BaseGuildTextChannel)) {
      await interaction.editReply("Choose a server text channel.");
      return;
    }
    const botMember = await guild.members.fetchMe();
    const requiredPermissions = [
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.ReadMessageHistory,
    ];
    if (!selectedChannel.permissionsFor(botMember)?.has(requiredPermissions)) {
      await interaction.editReply("I need View Channel, Send Messages, and Read Message History permissions there.");
      return;
    }

    await this.deleteGuildMessage(guildId, settings);
    this.stateStore.saveGuildSettings(guildId, {
      ...settings,
      channelId: selectedChannel.id,
      messageId: null,
    });
    this.guildMessages.delete(guildId);
    await this.updateGuildMessage(guildId);
    await interaction.editReply(`Hacklab status messages will be posted in <#${selectedChannel.id}>.`);
  }

  private isDeveloper(userId: string): boolean {
    return userId === this.config.developerUserId;
  }

  private isServerAdmin(interaction: ChatInputCommandInteraction): boolean {
    return Boolean(
      interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) ||
      interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild),
    );
  }

  private async hasOperationalAccess(
    interaction: ChatInputCommandInteraction,
    settings: GuildSettings,
  ): Promise<boolean> {
    if (this.isDeveloper(interaction.user.id) || this.isServerAdmin(interaction)) return true;
    if (!settings.allowedRoleIds.length || !interaction.guild) return false;
    try {
      const member = await interaction.guild.members.fetch(interaction.user.id);
      return settings.allowedRoleIds.some((roleId) => member.roles.cache.has(roleId));
    } catch (error) {
      console.error("Could not verify member roles:", error);
      return false;
    }
  }

  private renderStatusSummary(): string {
    if (this.status.deviceStatus !== "online") return "The ESP8266 is offline; hacklab occupancy is unavailable.";
    if (this.status.occupancy === "ON") {
      const elapsed = this.status.occupancySince === null ? "just now" : this.formatElapsed(this.status.occupancySince);
      return `The hacklab is occupied. Current session: ${elapsed}.`;
    }
    if (this.status.occupancy === "OFF") return "The hacklab is empty.";
    return "The ESP8266 is online, but the D6 state has not arrived yet.";
  }

  private formatElapsed(startedAt: number): string {
    const elapsedMinutes = Math.max(0, Math.floor((Date.now() - startedAt) / 60_000));
    const hours = Math.floor(elapsedMinutes / 60);
    const minutes = elapsedMinutes % 60;
    return hours > 0
      ? `${String(hours).padStart(2, "0")}h ${String(minutes).padStart(2, "0")}m`
      : `${String(minutes).padStart(2, "0")}m`;
  }

  private renderPresence(): { status: PresenceStatus; name: string } {
    if (this.status.deviceStatus !== "online") return { status: "idle", name: this.config.offlineText };
    if (this.status.openHouse === "ON") {
      const occupancy = this.status.occupancy === "ON"
        ? this.config.occupiedText
        : this.status.occupancy === "OFF"
          ? this.config.emptyText
          : this.config.unknownText;
      return { status: "online", name: `Open house · ${occupancy}` };
    }
    if (this.status.occupancy === "ON") {
      const elapsed = this.status.occupancySince === null ? "00m" : this.formatElapsed(this.status.occupancySince);
      return { status: "online", name: `${this.config.occupiedText} · ${elapsed}` };
    }
    if (this.status.occupancy === "OFF") return { status: "online", name: this.config.emptyText };
    return { status: "idle", name: this.config.unknownText };
  }

  private renderChannelMessage(): string {
    if (this.status.deviceStatus !== "online") return this.config.messageOfflineText;
    if (this.status.occupancy === "ON") {
      const startedAt = Math.floor((this.status.occupancySince ?? Date.now()) / 1000);
      return `${this.config.messageOccupiedText} · since <t:${startedAt}:R>`;
    }
    if (this.status.occupancy === "OFF") return this.config.messageEmptyText;
    return this.config.messageUnknownText;
  }

  private updatePresence(): void {
    if (!this.client.isReady()) return;
    const presence = this.renderPresence();
    if (presence.name === this.lastPresenceName && presence.status === this.lastPresenceStatus) return;
    this.client.user.setPresence({
      status: presence.status,
      activities: [{ name: presence.name, type: ActivityType.Playing }],
    });
    this.lastPresenceName = presence.name;
    this.lastPresenceStatus = presence.status;
  }

  private queueGuildUpdate(guildId: string): void {
    const previous = this.channelUpdates.get(guildId) ?? Promise.resolve();
    const update = previous
      .catch(() => undefined)
      .then(() => this.updateGuildMessage(guildId))
      .catch((error: unknown) => console.error(`Could not update status message for guild ${guildId}:`, error));
    this.channelUpdates.set(guildId, update);
  }

  private async updateGuildMessage(guildId: string): Promise<void> {
    const settings = this.stateStore.getGuildSettings(guildId);
    if (!settings.channelId) return;
    const messageState = await this.getGuildMessageState(guildId, settings);
    if (!messageState) return;

    if (this.config.deleteMessageWhenEmpty && this.status.deviceStatus === "online" && this.status.occupancy === "OFF") {
      if (messageState.message) await messageState.message.delete();
      messageState.message = null;
      messageState.lastContent = "";
      this.saveMessageId(guildId, null);
      return;
    }

    // A fresh post on the empty-to-occupied transition allows Discord to notify
    // users mentioned in the occupied message. Editing the old post would not.
    if (
      this.status.deviceStatus === "online" &&
      this.status.occupancy === "ON" &&
      messageState.message &&
      messageState.lastContent.startsWith(this.config.messageEmptyText)
    ) {
      await messageState.message.delete();
      messageState.message = null;
      messageState.lastContent = "";
      this.saveMessageId(guildId, null);
    }

    if (!messageState.message) {
      if (this.config.deleteMessageWhenEmpty && !(this.status.deviceStatus === "online" && this.status.occupancy === "ON")) return;
      messageState.message = await messageState.channel.send({ content: this.renderChannelMessage() });
      messageState.lastContent = messageState.message.content;
      this.saveMessageId(guildId, messageState.message.id);
      return;
    }

    const content = this.renderChannelMessage();
    if (content === messageState.lastContent) return;
    await messageState.message.edit({ content });
    messageState.lastContent = content;
  }

  private async getGuildMessageState(guildId: string, settings: GuildSettings): Promise<GuildMessageState | null> {
    const cached = this.guildMessages.get(guildId);
    if (cached?.channelId === settings.channelId) return cached;

    const channel = await this.client.channels.fetch(settings.channelId!);
    if (!(channel instanceof BaseGuildTextChannel)) {
      console.error(`Configured status channel ${settings.channelId} is not a text channel`);
      return null;
    }

    let message: Message | null = null;
    if (settings.messageId) {
      try {
        message = await channel.messages.fetch(settings.messageId);
      } catch (error) {
        console.warn(`Saved status message for guild ${guildId} was not found; it will be recreated:`, error);
        this.saveMessageId(guildId, null);
      }
    }

    const state = { channelId: channel.id, channel, message, lastContent: message?.content ?? "" };
    this.guildMessages.set(guildId, state);
    return state;
  }

  private async deleteGuildMessage(guildId: string, settings: GuildSettings): Promise<void> {
    if (!settings.channelId || !settings.messageId) return;
    try {
      const channel = await this.client.channels.fetch(settings.channelId);
      if (channel instanceof BaseGuildTextChannel) {
        const message = await channel.messages.fetch(settings.messageId);
        await message.delete();
      }
    } catch (error) {
      console.warn(`Could not remove the previous status message for guild ${guildId}:`, error);
    }
  }

  private saveMessageId(guildId: string, messageId: string | null): void {
    const settings = this.stateStore.getGuildSettings(guildId);
    this.stateStore.saveGuildSettings(guildId, { ...settings, messageId });
  }
}
