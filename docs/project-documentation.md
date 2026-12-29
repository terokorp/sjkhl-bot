# Is anyone at [Hacklab Seinäjoki](https://www.seinajokihacklab.com/)?

Before making the trip to the lab, members can check Discord to see whether
someone is there and how long the lab has been occupied. The labels on the
wall panel tell you who can join the session. **Private** means members only.
**Public** means an open house where visitors are welcome.

![The installed panel with Private on the left, Public on the right and a green glow above it](button_on_wall.jpg)

## Using the panel

- **Private (left)** marks a members-only session and tracks occupancy.
  The first member to arrive turns it on and the last to leave turns it off.
- **Public (right)** announces an open house. Turn it on when visitors are
  welcome. Turn it off when the event ends and the bot updates the original
  announcement.

If members stay to finish a project after an
open house, leave Private on and turn Public off. Once the change is confirmed,
the lights go from white to green and Discord still shows the lab as occupied.

| Light | What it means |
| --- | --- |
| Red | The lab is marked empty. |
| Green | A members-only session is underway. |
| Yellow | The bot is waiting for a switch change to settle. |
| White | An open house is underway. This takes priority over the occupancy color. |

In Discord, check the bot’s profile or run `/hacklab status show` for the
current occupancy. If the panel goes offline, the bot marks the status as
unavailable. The lights can go dark while the panel reconnects.

## Building the panel

The controller is a WeMos D1 mini based on the ESP8266. A buck converter
steps the supply voltage down to 5 V. Three individually addressable
WS2812D-F8 LEDs illuminate the wall above the switches.

![The switch mechanism and controller enclosure side by side during assembly](open%20enclosure.jpg)

Each input (D6 and D7) has its own 10 kΩ pull-up resistor connected to the
D1 mini’s 3.3 V pin. The resistor holds the input high when the switch is
open. Closing the switch connects the input to ground and pulls it low. The LEDs
share one data line from the controller. The first LED passes data to the
second, and the second passes it to the third.

| D1 mini pin | Connection |
| --- | --- |
| D6 | Private switch |
| D7 | Public switch |
| D5 | Data input of the first LED |

![Wiring diagram showing the two switches, D1 mini, three LEDs and 5 V converter](Diagram.png)

![WS2812D-F8 pinout showing data out, supply, ground and data in](WS2812D-F8-led.png)

### Fitting everything behind the switches

We designed the enclosure in [Krabix](https://www.krabix.cz/en/). The
[editable enclosure design](electronics-enclosure.krabix.json) can be opened
in Krabix to adjust the dimensions or export an STL or 3MF file for printing.

![Exploded view of the Krabix enclosure with the lid above the component mounts](enclosure_3d.png)

The three LEDs sit along the top edge of the printed box, above the converter.
The D1 mini sits below it, with the switch wires running to the front panel.

![Inside the printed enclosure with the LEDs lit green, the converter in the middle and the ESP8266 below](open_enclosure_powered.jpg)

## From a switch to Discord and back

The ESP8266 reports the switch positions over Wi-Fi to an MQTT broker.
The Discord bot reads those messages and sends a color back through the
broker. That round trip is why the panel can show yellow while the bot waits
to confirm a change.

The firmware waits for a stable input for 50 milliseconds to filter out
electrical contact bounce. The bot then gives people time to undo an
accidental flip. For example, if you turn Public on and immediately switch
it back off, the bot cancels the pending announcement.

After a confirmed occupancy change, the bot starts a cooldown. During that
time the lights can follow the switch, but Discord waits until the cooldown
ends before applying the final position. The bot saves the start time of an
occupied session so a restart won’t reset the elapsed time.

### MQTT messages

These topics use the default prefix `sjkhacklab/esp8266`. The table shows
the part after the prefix.

| Topic suffix | Sent by | Example payload |
| --- | --- | --- |
| `/input0` | Panel, for Private | `ON` or `OFF` |
| `/input1` | Panel, for Public | `ON` or `OFF` |
| `/status` | Panel or broker | `online` or `offline` |
| `/led/status/set` | Bot, for all three LEDs | `0F0` for green |
| `/led/0/set` through `/led/2/set` | MQTT client, for one LED | `FF8000` for amber |

The broker retains the latest switch positions and availability so a
restarting bot can pick up the current state immediately. If the panel loses
its connection unexpectedly, the broker publishes `offline` using MQTT’s
Last Will feature. On reconnect, the panel reports both switches again.
LED commands are sent without retention so the broker won’t replay an old
color.

The firmware can also play patterns stored on the board. For example, sending
`set notify` to `sjkhacklab/esp8266/led/1/set` with the supplied patterns
installed flashes the middle LED blue twice, then restores its status color.

## Setting up another panel

The [project repository](https://github.com/terokorp/sjkhl-bot) contains
the Arduino firmware, the TypeScript bot and the setup instructions.

1. Upload the firmware from `HacklabButtons` and install the LittleFS files,
   including the required MQTT CA certificate at `/cert.pem`, before saving
   credentials. A full filesystem upload replaces the saved
   configuration.
2. Configure Wi-Fi and MQTT over serial. On a previously configured board,
   send `CONFIG` within eight seconds of reset. Use `SAVE` to store the
   settings and `START` to connect. The board synchronizes its clock before
   validating the broker’s TLS certificate.
3. Configure the bot with the same broker and topic prefix, then start it.
   Keep the bot’s `.env` file, the board’s saved settings and any printer
   access codes private.
4. In Discord, use `/hacklab channel set` for the ongoing occupancy message
   and `/hacklab openhouse set` for event announcements. Each server can
   choose its own channels. Use `/hacklab timing show` to check the
   confirmation delay and cooldown.
5. Turn Private on. Check that the lights settle on green and that
   `/hacklab status show` reports the lab as occupied. Return the switch
   to the correct position for the lab.

## Optional printer notifications

The same bot can monitor Bambu Lab printers over a direct local MQTT
connection or through a separate MQTT bridge. Run `/hacklab printer status`
to check availability, print state and estimated time remaining. If several
printers are configured, select the one you’re using.

Run `/hacklab printer notify` in the channel where you want a mention.
The bot sends it once when the printer changes from `RUNNING` to `FINISH`.
Run the command again for the next print.
