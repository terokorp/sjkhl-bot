# Writing HacklabButtons LED patterns

A pattern is a plain text file that the ESP8266 plays locally. One MQTT message starts it. The MQTT topic selects the LEDs, so you can reuse the same file on one LED, the status group or the whole strip.

## Try a notification

Save this as `flash.txt` in this folder. It flashes amber for 300 ms, then reveals whatever was running underneath.

```text
modn       # Play once over the current display.
allFF8000  # Prepare amber on every selected LED.
sle300     # Show amber for 300 ms, then return to the previous display.
```

1. Install the file as `/patterns/flash.txt` on the board's LittleFS filesystem. Uploading only the firmware leaves pattern files unchanged. **A full filesystem upload replaces the saved `/config.txt`.** Back up the settings first or be ready to [configure the board over serial](../../../README.md#esp8266-setup).
2. Publish `set occupied` to `sjkhacklab/esp8266/led/status/set` with **retain disabled**. The first three LEDs should turn green. This uses the included [occupied.txt](occupied.txt).
3. Publish `set flash` to `sjkhacklab/esp8266/led/1/set`. Only the middle LED should turn amber and then return to green.

Use your configured MQTT root if it differs from `sjkhacklab/esp8266`. The payload uses the exact filename without `.txt`. To try a pattern already included in this folder, use `set notify` for [two blue flashes](notify.txt).

## Choose a playback mode

Put the mode on the first instruction line.

| Mode | What happens at the end of the file | What MQTT `exit` does |
| --- | --- | --- |
| `mods` | Shows pending changes and keeps the final color. | Lets the pattern finish. |
| `modn` | Removes the notification and reveals the underlying display. | Dismisses the notification immediately. |
| `modi` | Starts again from the beginning. | Stops immediately, keeping the displayed color. |
| `modl` | Starts again from the beginning. This is the default. | Waits until the next `ext` instruction, then stops on the displayed color. |

For a steady indicator, copy [empty.txt](empty.txt), [occupied.txt](occupied.txt) or [openhouse.txt](openhouse.txt) and change the color. For a repeating signal, start with [blink.txt](blink.txt).

A notification must start with `modn`, contain no other mode instructions and use only forward jumps. Give the last frame a `sle` so it stays visible before the notification ends. Underlying animations keep running, so an LED rejoins its group in sync. A second notification replaces the first on overlapping LEDs.

## Build a frame

Write one lowercase instruction per line. Attach arguments directly to the command. Blank lines are fine. Everything after `#` is a comment, so colors inside files use **six hexadecimal digits without a leading #**. The pairs in `RRGGBB` set red, green and blue from `00` (off) to `FF` (full).

| Instruction | Effect |
| --- | --- |
| `allFF8000` | Prepare amber on every LED in the target. |
| `set01FFFF00` | Prepare yellow on the second LED in the target. |
| `set00FF000000FF00` | Prepare red and green on consecutive LEDs starting at index `00`. Append six digits per color. |
| `clr` | Prepare black on every selected LED. Equivalent to `all000000`. |
| `shw` | Display all prepared changes together and yield until the next firmware loop. |
| `sle500` | Display all prepared changes together and wait 500 milliseconds. Other patterns keep running. |
| `ext` | Check for a pending exit request in `modl`. Without a request, continue. |
| `jmp0001` | Continue at instruction index 1, the second instruction. Jumping does not display changes. |

The board keeps changes in a working buffer until `shw` or `sle`. You can clear a frame, set several colors and show them together without a visible black flash. LEDs you leave untouched retain their previous colors. Use `sle` when you need a visible pause. A `shw` before `sle` is unnecessary.

## Map pattern addresses to LEDs

MQTT numbers physical LEDs from **0**. Inside a file, `set` uses a **two-digit hexadecimal index starting at 00** relative to the selected target.

| MQTT topic suffix | `00` | `01` | `02` | `all` |
| --- | --- | --- | --- | --- |
| `led/1/set` | LED 1 | Ignored | Ignored | LED 1 |
| `led/status/set` | LED 0 | LED 1 | LED 2 | LEDs 0–2 |
| `led/all/set` | LED 0 | LED 1 | LED 2 | LEDs 0–2 |

The Hacklab button has three LEDs. To turn the **middle LED** yellow in a group pattern, use `set01FFFF00` followed by `shw`. When the MQTT topic already selects the middle LED (`led/1/set`), its only relative index is `00`, so use `set00FFFF00` or `allFFFF00`.

Other builds can set `HACKLAB_LED_COUNT` in [LedControl.h](../../LedControl.h) from 1 to 8. On a longer strip, `led/all/set` covers the entire strip while `led/status/set` still selects the first three LEDs.

Addresses outside the target are ignored. `FF` means index 255. Use the `all` instruction to fill a target of any size.

## Example: move a light across three LEDs

Save as `chase.txt` and send `set chase` to the status group. The numbers in the comments show how to count jump destinations.

```text
modl         # 0: Loop and allow a graceful exit.
clr          # 1: Clear the working frame.
set00FF0000  # 2: Prepare red on the first LED.
sle250       # 3: Show the first frame for 250 ms.

clr          # 4: Remove red from the next frame.
set0100FF00  # 5: Prepare green on the second LED.
sle250       # 6: Show the second frame for 250 ms.

clr          # 7: Remove green from the next frame.
set020000FF  # 8: Prepare blue on the third LED.
sle250       # 9: Show the third frame for 250 ms.
ext          # 10: Stop on blue if an exit was requested.
jmp0001      # 11: Go back to the first clear instruction.
```

Jump indices are **decimal** and start at zero. Count the mode and each instruction, skipping comments and blank lines. A packed `set` counts as one jump destination even if it writes multiple colors. Recheck jump indices after editing. For a simple loop back to the beginning, reaching the end of a looping file is enough.

## Change or stop a running pattern

Publish these payloads to the same target or a smaller one.

- `exit` follows the mode rules above. A `modl` pattern needs a reachable `ext` to respond.
- `stop` freezes the visible color and cancels both the notification and the underlying animation.
- `off` cancels both layers and turns the selected LEDs off.
- A solid color such as `00FF00` or a regular pattern such as `set blink` replaces both layers on the selected LEDs. Other LEDs keep their timing and original indices.

## Troubleshooting

- **Nothing changed.** Check the target, filename and LittleFS upload. Look for `Invalid LED command or pattern` on serial at 115200 baud. A rejected file leaves the current pattern running.
- **An animation seems stuck.** Make sure every loop reaches `sle` or `shw`. The interpreter pauses after 32 compiled instructions per firmware loop without displaying unfinished work.
- **A pattern disappears.** Either button changing state clears the status group. Losing Wi-Fi or MQTT clears all LEDs. A fresh bot response can also replace a pattern.
- **A file is rejected.** Use a name of 1–32 letters, digits, underscores or hyphens, plus `.txt`. Save plain text without a byte order mark. Keep the file within 8192 bytes and each line within 127 bytes before LF, including comments. The limit is 128 compiled instructions. Each color in a packed `set` uses one compiled instruction. Jump destinations must exist.
