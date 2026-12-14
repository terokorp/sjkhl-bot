# SJK Makespace Discord Bot

This project contains the Discord and MQTT side of a small system that reports
whether someone is in the SJK Hacklab. The system has two parts:

1. An ESP8266 reads a physical switch and publishes its state to MQTT.
2. This Discord bot subscribes to that MQTT state, shows occupancy and elapsed
   time in its profile, sends an LED color response, and can post status in
   each configured Discord server.

## Current project state

The bot connects to Discord and the MQTT broker, tracks the retained D6 state,
responds to state messages with a non-retained LED color command, and can manage
an occupancy message in each configured server. Its profile shows occupancy
and the elapsed time while occupied.

The ESP8266 firmware is maintained in
[`HacklabButtons/HacklabButtons.ino`](HacklabButtons/HacklabButtons.ino).

## Code structure

In TypeScript, each source file is a **module**. Modules can export classes and
types for other files to import. The Discord and MQTT integrations are kept in
separate service classes, while `index.ts` coordinates the application:

| File | Responsibility |
| --- | --- |
| `src/index.ts` | Core flow: tracks D6 and printer state, starts the services, runs the timer, and sends LED responses |
| `src/discord-service.ts` | Discord profile, per-server status messages, printer notifications, and slash commands |
| `src/mqtt-service.ts` | MQTT connection, subscriptions, and LED response publishing |
| `src/printer-config.ts` | Loads and validates per-printer JSON connection settings |
| `src/state-store.ts` | Persists occupancy timer, switch timings, server settings, and printer notification subscriptions |
| `src/config.ts` | Loads and validates environment configuration |
| `src/types.ts` | Shared occupancy and device status types |

## System behavior

Set `ENABLE_OCCUPANCY_BUTTON=false` or `ENABLE_OPENHOUSE_BUTTON=false` in `.env`
to make the bot ignore D6 occupancy or D7 open house input, respectively. Both
default to `true`.

- D6 is the occupancy switch. The firmware uses `INPUT_PULLUP`: a switch
  connecting D6 to GND reports `ON` (someone is in the hacklab); an open switch
  reports `OFF` (no one is detected).
- The ESP8266 publishes retained `ON` or `OFF` messages to
  `<topic-prefix>/input0`. The bot also accepts the legacy `<topic-prefix>/d6`
  topic.
- The bot subscribes to those topics, updates its profile, and responds with
  LED colors. A D6 change uses `LED_COLOR_PENDING` during the configurable
  settling delay, then switches to the occupied or empty color. Returning D6
  to the current occupancy cancels the delay and restores that color
  immediately. A settled D6 change starts the configurable cooldown; flips
  during cooldown change the LED only. D7 uses its own
  `LED_COLOR_OPENHOUSE_PENDING` during the same delay and announces open house
  only if it remains ON when the delay ends. Each server can configure its own
  status channel with slash commands. D7's pending or active color takes
  priority over D6's occupancy colors.
- D7 is the open house input. A live transition to `ON` sends an open house
  announcement to each server's separately configured announcement channel.
  The retained D7 state published when the ESP reconnects is ignored, so a
  restart does not announce an already-open event again.

The default topic prefix is `sjkhacklab/esp8266`, so the current firmware
publishes:

| Topic | Meaning |
| --- | --- |
| `sjkhacklab/esp8266/input0` | Input 0 (D6) occupancy state: retained `ON` or `OFF` |
| `sjkhacklab/esp8266/input1` | Input 1 (D7) open house state: retained `ON` or `OFF` |
| `sjkhacklab/esp8266/status` | ESP MQTT connection status: retained `online` or `offline` |
| `sjkhacklab/esp8266/led/status/set` | Bot response: set all three status LED colors together |
| `sjkhacklab/esp8266/led/1/set` through `/led/3/set` | Set an individual LED color |

For compatibility with older firmware, the bot also subscribes to
`<topic-prefix>/d6` and `<topic-prefix>/d7` as aliases for `input0` and
`input1`.

Printers are configured as JSON files in `./data/printers` (inside Docker,
`/app/data/printers` in the mounted `/app/data` volume). Use one JSON file per printer. Direct
connections make the bot connect to the printer's local MQTT server; bridge
connections read whole JSON reports from the bot's existing broker connection.

Direct connection example (`data/printers/a1.json`):

```json
{
  "enabled": true,
  "id": "a1",
  "name": "Bambu Lab A1",
  "host": "192.168.1.100",
  "serial": "your-printer-serial",
  "accessCode": "your-printer-lan-access-code"
}
```

Bridge connection example (`data/printers/p1s.json`):

```json
{
  "enabled": true,
  "id": "p1s",
  "name": "Bambu Lab P1S",
  "topic": "sjkhacklab/bambulab_p1s"
}
```

For bridge entries, `topic` is the report topic the bridge publishes to, and
the bot reads availability from `<topic>/status`. The bridge and bot must use
the same remote broker configured by `MQTT_URL`, `MQTT_USERNAME`, and
`MQTT_PASSWORD`. Direct connections use local MQTT over TLS on port 8883, with
username `bblp`; the local printer certificate is self-signed. The bot infers
direct mode when `host`, `serial`, and `accessCode` are all present; otherwise,
it infers bridge mode when `topic` is present. An explicit `connection` field
(`direct` or `bridge`) is also accepted to override inference. Keep printer
JSON files private because they contain LAN access codes. Set `"enabled":
false` to keep a printer's configuration while preventing the bot from
connecting to it or showing it in printer commands. The field defaults to
`true` when omitted. With no enabled printers, the bot continues to run its
other features without connecting to a printer, and `/hacklab printer` is
omitted. Restart the bot after changing printer configs so Discord commands
are refreshed.

Use `/hacklab printer status` to view a printer's state and estimated
remaining time. When exactly one printer is enabled, the printer option is
omitted and the bot uses that printer automatically; with multiple printers,
choose one. `/hacklab printer notify` follows the same selection behavior and
arms a one-time completion ping in the current channel. Notifications are
tracked independently for each printer and persist in the bot's state file.

The firmware defaults to the MQTT broker `mqtt.koodaa.net` on port `8883`
using TLS. Broker credentials and the topic prefix can be changed through the
serial setup commands below. Configure the bot with the same broker credentials
and topic prefix. Each ESP8266 generates its MQTT client ID from its MAC
address, so multiple boards can connect without sharing a client ID.

### Discord status and timer

The bot profile activity shows a configurable occupied label followed by the
elapsed time (updated once per minute). When D6 is `OFF`, it shows a
configurable empty label. If the ESP8266 is offline or its state is unknown,
the bot switches to Discord's idle (Away) presence and shows an unavailable or
waiting label. The timer start is saved to `data/occupancy.json` and persists
across bot/container restarts.

To invite the bot to a server, use the invite URL printed in its startup log or
create an OAuth2 invite with the `bot` and `applications.commands` scopes. It
needs View Channel, Send Messages, and Read Message History permissions.

Use `/hacklab channel set` to select a text channel. The bot creates its own
status message there, stores the message ID per server, and shows when the
current occupied session started with Discord's relative timestamp (for
example, “2 hours ago”). Discord renders that timestamp locally, so the channel
message does not need a periodic timer edit. `/hacklab channel clear` disables
the channel message. These settings are stored in the mounted `data` directory,
so each server keeps its channel and message across restarts.

Configure a separate destination for D7 announcements with
`/hacklab openhouse set`, and disable them with `/hacklab openhouse clear`.
When D7 stays `ON` through the configured switch delay, the bot sends
“🏠 Open house is now open!” to the configured channel in each server. D7 `OFF`
edits that announcement to show that open house has ended. Set
`MESSAGE_OPENHOUSE_ENDED_TEXT` in `.env` to customize that text. The announcement
is deleted 24 hours after it was posted, including after a bot restart. A quick
return to the previous D7 state cancels
the delay and restores the occupancy LED color. While D7 is settled `ON`, the
bot profile activity shows `Open house` alongside the current occupancy; it
returns to the occupancy activity after D7 settles `OFF`.

When the lab changes from empty to occupied, the bot deletes the empty post and
sends a fresh occupied post. To notify a Discord role, add its mention to
`MESSAGE_OCCUPIED_TEXT`, for example `🟢 <@&123456789012345678> Hacklab is
occupied`. Discord only sends the role notification when the role is mentionable
or the bot has permission to mention it.

Anyone can use `/hacklab printer status` and `/hacklab printer notify`.
Server admins (Administrator or Manage Server) can grant a role with
`/hacklab access grant`. Server admins and members with a role granted access
can use the `/hacklab channel`, `/hacklab openhouse`, and `/hacklab timing`
commands, and `/hacklab empty` to set the shared occupancy to OFF if
the physical switch was left on. The command follows the configured switch
delay and cooldown. Use `/hacklab access revoke` to remove role access. Only
server admins can grant or revoke roles.

Use `/hacklab timing show` to view the switch delay and cooldown. Use
`/hacklab timing set delay:<seconds> cooldown:<seconds>` to change them; delay
accepts 0–300 seconds and cooldown accepts 0–3600 seconds. These timings apply
to the shared physical switch across all servers and persist in the bot's state
file. The pending LED color is set with `LED_COLOR_PENDING` in `.env` (default
`FF0`, yellow). D7's delay color is set with `LED_COLOR_OPENHOUSE_PENDING`
(default `00F`, blue), and its settled ON color is set with
`LED_COLOR_OPENHOUSE` (also default `00F`).

Command access is checked by the bot. Unauthorized users receive an ephemeral
denial even if the command appears in their slash-command picker.

Set `DELETE_STATUS_MESSAGE_WHEN_EMPTY=true` to delete the channel message when
the ESP is online and D6 reports `OFF`. The bot recreates the message when D6
returns to `ON`. Keep the `./data` volume so the bot can remember the current
message ID and occupancy timer after a restart.

### WS2812D-F8 status indicator

The firmware uses the first three LEDs in the eight-pixel WS2812D-F8 as
remotely controlled indicators; the other five remain off. Connect the LED
data-in pin to ESP8266 D5, and connect the LED ground and ESP8266 ground
together. Install the `Adafruit NeoPixel` Arduino library in addition to
`PubSubClient`.

Publish a color to `<topic-prefix>/led/status/set` to set all three LEDs to
the same color. To control them separately, publish to
`<topic-prefix>/led/1/set`, `/led/2/set`, or `/led/3/set` (LEDs are numbered
from 1). Three-digit HTML shorthand and six-digit RGB hex are accepted, with
an optional leading `#`:

| Payload | Color |
| --- | --- |
| `F00` or `#F00` | Red |
| `0F0` | Green |
| `00F` | Blue |
| `FF8000` | Orange |

The ESP subscribes to these topics after connecting to MQTT. The bot responds
to D6 `ON` with the configurable occupied color (default green, `0F0`) and
`OFF` with the empty color (default red, `F00`). It publishes without the MQTT
retain flag: the LED clears whenever the debounced D6 switch state changes or
the ESP detects a Wi-Fi/MQTT disconnect, and lights again after a fresh server
response. Retained colors could replay an old response after reconnect. Invalid
payloads are ignored and reported on the serial console.

## ESP8266 setup

Open the firmware sketch in the Arduino IDE with an ESP8266 board package
installed. The sketch uses `ESP8266WiFi`, `WiFiClientSecureBearSSL`,
`LittleFS`, and the `PubSubClient` and `Adafruit NeoPixel` libraries. Select
the correct ESP8266 board and serial port, upload the sketch, then open Serial
Monitor at **115200 baud** with a newline line ending.

On startup, the board checks LittleFS for saved settings. If no Wi-Fi network
is saved, serial setup stays open. If settings already exist, send `CONFIG`
within the first 8 seconds after reset to enter setup mode. Enter one command
per line:

```text
ADD WIFI MakerSpaceStation|your-wifi-password
ADD WIFI Another Network|another-password
SET MQTT HOST mqtt.koodaa.net
SET MQTT PORT 8883
SET MQTT USER upload
SET MQTT PASSWORD your-mqtt-password
SET TOPIC PREFIX sjkhacklab/esp8266
SHOW
SAVE
START
```

`ADD WIFI <ssid>|<password>` adds a network; up to five can be saved. For an
open Wi-Fi network, leave the password empty after the `|`. The ESP tries the
saved networks in order, waiting up to 15 seconds for each, and repeats the
list until it connects. Use `SHOW` to see the saved SSIDs and their list
numbers; passwords are hidden. Remove a network with `REMOVE WIFI <number>`.

`SAVE` writes the Wi-Fi and MQTT settings to LittleFS. `START` leaves setup and
continues normal operation. Existing single-network settings are still read
and are converted to the current settings format on the next save. The
settings file is stored on the device and is not encrypted at rest.

The ESP synchronizes its clock before connecting to the TLS MQTT broker so it
can validate the server certificate. On successful MQTT connection it
publishes the retained online status and current input states. The status
topic has a retained `offline` last will for an unexpected disconnect.

## Bot configuration and running

Install dependencies and create a local environment file:

```sh
npm ci
cp .env.example .env
```

Set `DISCORD_TOKEN`, `MQTT_USERNAME`, and `MQTT_PASSWORD` in `.env`. The MQTT
URL and topic prefix default to the firmware's current settings. Presence text
and LED colors can also be changed in `.env`. Keep `.env` private; it contains
bot and broker credentials.

Run locally with `npm run dev`, or build and start with `npm run build` and
`npm start`. The Docker Compose service reads `.env` and mounts `./data` so the
occupancy timer survives container restarts.

To deploy from Git without cloning the project, download
[`docker-compose.git.yml`](https://raw.githubusercontent.com/terokorp/sjk-makespace-bot/develop/docker-compose.git.yml)
and [`.env.example`](https://raw.githubusercontent.com/terokorp/sjk-makespace-bot/develop/.env.example)
into the same directory. Copy `.env.example` to `.env`, add your Discord token
and any MQTT credentials, then start the service:

```sh
docker compose -f docker-compose.git.yml up -d --build
```

This compose file builds the image directly from the repository's `develop`
branch and stores runtime data in a local `./data` directory.

Available scripts are `npm run dev`, `npm run build`, `npm start`, and
`npm run watch`.

