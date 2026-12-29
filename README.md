# SJK Makespace Discord Bot

This project contains the Discord and MQTT side of a small system that reports
whether someone is at [Hacklab Seinäjoki](https://www.seinajokihacklab.com/). The system has two parts:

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
| `sjkhacklab/esp8266/led/0/set` through `/led/2/set` | Control one LED |
| `sjkhacklab/esp8266/led/all/set` | Control all three LEDs |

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
(default `FF0`, yellow), and its settled ON color is set with
`LED_COLOR_OPENHOUSE` (default `FFF`, white).

Command access is checked by the bot. Unauthorized users receive an ephemeral
denial even if the command appears in their slash-command picker.

Set `DELETE_STATUS_MESSAGE_WHEN_EMPTY=true` to delete the channel message when
the ESP is online and D6 reports `OFF`. The bot recreates the message when D6
returns to `ON`. Keep the `./data` volume so the bot can remember the current
message ID and occupancy timer after a restart.

### WS2812D-F8 status indicator

The Hacklab button has **three LEDs** on D5 with a shared ground.
Publish one **non-retained** command to `<topic-prefix>/led/<target>/set`.
Both `status` and `all` select all three LEDs on this board. MQTT targets
`0`, `1` and `2` correspond to group pattern indices `00`, `01` and `02`.
The middle LED is index `01` in a group and MQTT target `1`. When upgrading from one-based topics, subtract one from each individual LED number.

For other boards, set `HACKLAB_LED_COUNT` in [LedControl.h](HacklabButtons/LedControl.h)
or pass a build flag such as `-DHACKLAB_LED_COUNT=8` to all C++ compilation units.
The firmware supports 1–8 LEDs. The `all` target covers the full strip,
`status` covers up to the first three LEDs, and individual topics run from
`0` through `HACKLAB_LED_COUNT - 1`. See the [pattern guide](HacklabButtons/data/patterns/README.md)
for examples.

| Example topic suffix | Payload | Result |
| --- | --- | --- |
| `led/status/set` | `0F0` | Solid green on LEDs 0–2 |
| `led/1/set` | `blink FF8000 500` | LED 1 alternates orange and off every 500 ms |
| `led/all/set` | `setcolor #0000FF` | Solid blue across the strip |
| `led/status/set` | `set pending` | Blink yellow, 500 ms on and 500 ms off |
| `led/status/set` | `set occupied` | Steady green |
| `led/status/set` | `set empty` | Steady dim red |
| `led/status/set` | `set openhouse` | Steady white |
| `led/status/set` | `set notify` | Flash sky blue twice, then return to the previous display |
| `led/1/set` | `stop` | Freeze LED 1 at its displayed color |
| `led/status/set` | `exit` | Request a pattern exit according to its mode |
| `led/all/set` | `off` | Stop playback and clear the strip |

Colors accept three or six hex digits with an optional leading `#`.
The built-in `blink` interval is 1–65535 ms per phase. A new command
takes over only its target. Other LEDs keep their original pattern timing
and positions. Invalid commands and missing or malformed patterns leave
the current display running.

The bot still responds to D6 with solid green for occupied and red for empty
by default. Either debounced input change clears LEDs 0–2. Wi-Fi or MQTT loss
stops playback and clears all three LEDs. Retained LED commands could replay
stale status on reconnect.

#### Buffered patterns

Built-in colors and blinking require no pattern files. For named patterns,
install the files from [the sketch data folder](HacklabButtons/data/patterns)
under `/patterns/` on LittleFS. **Uploading a complete filesystem image
replaces the saved /config.txt too.** Preserve that file or be ready to
reconfigure over serial. MQTT selects local files by name without the
extension (1–32 letters, digits, underscores or hyphens).

The named status patterns use fixed colors from `.env.example`. Changes to the
bot's color settings do not update the files. For example, `set occupied` runs:

```text
mods       # Run once and leave the final color on display.
all00FF00  # Set every LED in the target to green for occupied.
shw        # Display all selected LEDs together.
```

Pattern addresses start at
hex `00` relative to the original target. On `led/1/set`, address `00`
means LED 1 and writes to other addresses are ignored. Use `all` for a
pattern that fills any target size, as in [blink.txt](HacklabButtons/data/patterns/blink.txt).

| Instruction | Effect |
| --- | --- |
| `set01FFFF00` | Stage yellow at relative address 01. Append more six-digit colors for consecutive LEDs. |
| `allFF0000`, `clr` | Stage red or black on all owned LEDs |
| `shw` | Commit this pattern's frame and yield until the next loop |
| `sle500` | Commit and wait 500 ms without blocking other patterns |
| `jmp0001` | Jump to decimal instruction index 1, the second instruction, without committing |
| `modl`, `ext` | Loop (default) and honor an exit request at `ext` |
| `modi` | Loop and honor exit immediately |
| `mods` | Run once and commit pending changes at the end |
| `modn` | Run once over the current display and reveal it again at the end |

#### Temporary notifications

Start a notification file with `modn` and use `sle` to hold each visible
frame, including the last one. At end of file the notification disappears.
The [notify.txt example](HacklabButtons/data/patterns/notify.txt) lasts
400 ms. Send `set notify` to `led/1/set` to flash just the second LED.
Any underlying animation keeps running so the LED rejoins its group in sync.
Use only one mode instruction in a notification. Backward jumps and jumps
to the current instruction are rejected to prevent endless notifications.

Each LED can show one notification at a time. A newer notification replaces
the previous one on overlapping LEDs. Send `exit` to dismiss it early, or
`stop` to freeze the visible color and cancel both layers. A regular color
or pattern command replaces both layers on its target.

Blank lines and `#` comments do not count toward jump indices. Loops need
a `shw` or `sle` to display changes. Each pattern runs up to 32 instructions
per loop. The strip receives at most one update per loop, combining only
committed changes. Limits are 8 KiB per file, 127 bytes per line before LF
and 128 compiled instructions (each packed color counts as one write).

Run the host tests from the repository root with a C++11 compiler:

```sh
g++ -std=c++11 tests/led_control.cpp HacklabButtons/LedControl.cpp -o led-check
./led-check
```

## ESP8266 setup

Open the firmware sketch in the Arduino IDE with an ESP8266 board package
installed. The sketch uses `ESP8266WiFi`, `WiFiClientSecureBearSSL`,
`LittleFS`, and the `PubSubClient` and `Adafruit NeoPixel` libraries. Select
the correct ESP8266 board and serial port, upload the sketch, then open Serial
Monitor at **115200 baud** with a newline line ending.

MQTT requires [cert.pem](HacklabButtons/data/cert.pem) at `/cert.pem` on
LittleFS. The supplied file contains ISRG Root X1. Upload the contents of
`HacklabButtons/data` to LittleFS before configuring a new board. On an
existing board, preserve `/config.txt` before replacing the filesystem image.

To change the broker's trusted CA, replace `/cert.pem` with the appropriate
PEM certificate and restart the board. No firmware rebuild is needed.
If the file is missing, empty or unreadable by BearSSL, the board reports
the error over serial and leaves MQTT disabled until restart.

### Serial AT commands

Device configuration is serial-only. This includes Wi-Fi credentials, MQTT
broker settings and the topic prefix. The board publishes both button states
over MQTT and accepts LED colors over MQTT. It never interprets MQTT payloads
as serial commands.

Send one uppercase command per line (maximum 255 bytes). The following
commands work during startup and normal operation. Each command
ends with `OK` or `ERROR`. The board does not echo credentials.

| Command | Action |
| --- | --- |
| `AT` | Check serial communication |
| `AT+HELP` | List commands |
| `AT+SHOW` or `AT+CONFIG?` | Show numbered networks and MQTT settings without passwords |
| `AT+GMR` | Show firmware version |
| `AT+CAPABILITIES` | Report Wi-Fi support |
| `AT+WIFISCAN` | List nearby networks, one `+WIFISCAN:` line per SSID |
| `AT+WIFICONNECT="My Network","my password"` | Connect and save settings on success |
| `AT+RST` | Restart the board |

During the startup window, an AT command keeps setup open until a successful
`AT+WIFICONNECT`, `AT+START` or reset. Use `""` for an open network's password.
A successful connection reports the IP address, updates the matching SSID
or adds a network to the end of the five-entry list, and saves all current
settings, including pending MQTT edits. A failed connection leaves saved
credentials unchanged.

Scanning and connecting pause button polling. Connecting interrupts the
current MQTT session and can take up to 10 seconds per attempt.

### Manual setup and MQTT settings

These AT commands replace the old plain-text setup commands. To edit settings
on a running board, send `AT+RST`, then `AT+CONFIG` within eight seconds.
Without saved networks, boot setup stays open automatically.

```text
AT+CONFIG
AT+WIFIADD="MakerSpaceStation","your-wifi-password"
AT+WIFIADD="Another Network","another-password"
AT+MQTTHOST=mqtt.koodaa.net
AT+MQTTPORT=8883
AT+MQTTUSER=upload
AT+MQTTPASSWORD=your-mqtt-password
AT+MQTTROOT=sjkhacklab/esp8266
AT+SHOW
AT+SAVE
AT+START
```

`AT+WIFIADD` stages a network or updates an existing SSID without connecting.
Use `AT+WIFIREMOVE=2` to remove the second entry shown by `AT+SHOW`.
Up to five networks can be saved. The ESP tries the
saved networks in order, waiting up to 15 seconds for each, and repeats the
list until it connects.

Enter MQTT values without quotes. Use `AT+MQTTPASSWORD=` to clear the
password. The port must be 1–65535. The topic root cannot contain MQTT
wildcards. Trailing slashes are removed.

`AT+SAVE` writes all settings to LittleFS. `AT+START` begins normal operation
without saving. Existing single-network settings are still read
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

## License

Built at [Hacklab Seinäjoki](https://www.seinajokihacklab.com/). We encourage other labs to adapt this project, share
what they learn, and contribute improvements.

The Discord bot and ESP8266 firmware are licensed under the
[GNU Affero General Public License](LICENSE), version 3 or, at your option,
any later version (`AGPL-3.0-or-later`). Third-party components retain their
own licenses.

