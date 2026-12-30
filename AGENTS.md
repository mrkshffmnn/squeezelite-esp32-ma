# AGENTS.md

Guidance for coding agents working in this repository. Written because most of
what follows is not discoverable from the code, and several items below have
already cost real debugging time.

## What this is

A trimmed fork of [squeezelite-esp32](https://github.com/sle118/squeezelite-esp32)
for AI-Thinker ESP32-A1S speakers running as slimproto players. Standalone — no
upstream merges are planned. The goals are reliable WiFi reconnection and
carrying only what this hardware can use.

## Hard constraints

Do not break these. If a change would, stop and ask.

- **Bluetooth sink must keep working.** The speaker is an A2DP receiver for any
  Bluetooth audio source. Keep `components/driver_bt/bt_app_sink.c`.
- **Multi-room sync must keep working.** All units stay on slimproto.
- **One binary for all units.** No per-device build variants.
- **Stay on ESP-IDF 4.3/4.4.** Do not attempt a 5.x migration —
  `components/_override` depends on 4.3 internals.

## Build

ESP-IDF v4.3.x, xtensa-esp32-elf GCC 8.4.0.

```sh
idf.py -DBUILD_NUMBER=lean build
```

- **Always pass `-DBUILD_NUMBER`.** It becomes `CUSTOM_VERSION`, which reaches
  the slimproto handshake.
- **Run `reconfigure` after adding or restoring source files**, or after
  rebuilding the web UI. CMake globs `SRC_DIRS` at configure time and silently
  misses new files otherwise.
- `sdkconfig` is generated and gitignored. `sdkconfig.defaults` at the root is
  tracked and is what IDF actually reads. `build-scripts/` holds the original
  seed, which has since diverged.
- If the Python environment complains about `pkg_resources`, note that IDF 4.3
  requires setuptools `<81`.

Two version strings, easily confused:

| | source | surfaces as |
| --- | --- | --- |
| `PROJECT_VER` | `version.txt` | `status.json` `version`, boot banner |
| `CUSTOM_VERSION` | `-DBUILD_NUMBER` | slimproto HELO `Firmware=` |

## Web UI

Vite + Preact + TypeScript, no CSS framework. Source in
`components/wifi-manager/webapp`.

```sh
cd components/wifi-manager/webapp && npm install && npm run build
```

That runs `vite build`, then `tools/embed.mjs`, which gzips `dist/` and
regenerates `webapp.cmake`, `webpack.c` and `webpack.h`. **Commit `dist/`** — the
IDF build embeds from it and never runs npm. Then `reconfigure`, because the
content hashes changed.

The generated files keep the names `webpack.c`/`.h` from the previous toolchain
deliberately: `http_server_handlers.c` does `#include "webapp/webpack.h"` and
wifi-manager's `CMakeLists.txt` globs `SRC_DIRS webapp`, so the UI can be
replaced without touching any C.

**Three C-side constraints shape the Vite config. Breaking any of them breaks
serving:**

1. Only `/css/*`, `/js/*`, `/icons*` and `/favicon*` reach the static handler, so
   build output goes to `js/` and `css/`, not Vite's default `assets/`.
2. `resource_get_index()` matches with `strstr(entry, requested)`, not equality —
   which is why a request for `/js/index.<hash>.js` finds the stored `.gz` entry.
3. `target_add_binary_data()` derives symbols from the basename with every
   non-alphanumeric character replaced by `_`. `tools/embed.mjs` reproduces that
   exactly.

Develop without hardware:

```sh
npm run dev                                  # mock/ has a payload for every GET
VITE_DEVICE=http://<device-ip> npm run dev   # proxy the JSON endpoints to a unit
```

Field wording comes from the firmware's own argument glossary at
`GET /commands.json` (`cmd_to_json_with_cb` in `cmd_config.c`). Read that before
adding hardware fields.

## HTTP contract

```
GET    /ap.json /scan.json /config.json /status.json /messages.json /commands.json
       /diag.json?since=<seq>
POST   /commands.json /config.json /connect.json /reboot.json /reboot_ota.json
       /recovery.json /flash.json
DELETE /connect.json
```

`POST /config.json` takes `{"config": {"<key>": {"type": 33, "value": "..."}}}`
and stores each key independently — which is what makes per-field saving work,
and means a failure is genuinely scoped to one key. `fwurl` is intercepted rather
than stored: it starts an OTA.

Settings can be changed remotely over this API; no serial required.

## Traps

Each of these has caused a real bug here.

**State machine array indexing.** Every root's states live in a plain `state_t[]`
indexed by `int`, so an enumerator belonging to one root will happily index
another root's array — in bounds, wrong state, silent. No warning flag catches
it: GCC 8.4 with `-Wall -Wextra -Wconversion` says nothing, and
`-Wenum-conversion` does not exist before GCC 10. This caused a lockup where a
dropped connection left the device stuck in AP mode.

> Reach states **only** through `NM_STATE` / `ACTIVE_STATE` / `CONFIGURING_STATE`
> in `network_manager_handlers.c`. They paste the root's name into the index
> constant, so naming a state from the wrong root fails to compile. Never
> subscript the arrays directly.

**NVS defaults only apply to absent keys.** `register_default_string_val()` in
`esp_app_main.c` writes a default only when the key is missing. Changing a value
in `defaultStringVals[]` therefore does nothing to a unit that already has the
key — which is every unit past first boot. Existing units need an explicit
`nvs_set`, or a `POST /config.json`.

**Queue message ownership.** `network_async_lost_connection()` clones the
disconnect event into PSRAM and `network_async_connect()` strdups credentials.
`network_task` frees `disconnected_event`, `ssid`, `password` and `strval` after
`dispatch_event`. Do not rely on the `FREE_AND_NULL` calls in exit handlers:
`event_parameters` points at `network_task`'s stack-local `msg`, and every
`network_async_*` memsets its message, so an exit handler running on a later
dispatch frees nothing.

**Line endings.** The C sources are CRLF; Markdown and everything under
`webapp/` is LF. A literal `\n` pattern in a script silently fails to match a
CRLF file. Use `\r?\n`, or read and write in binary. `.gitattributes` is
`* -text` so working-tree bytes match committed bytes exactly. MSYS `grep` strips
CR, so `grep -c $'\r'` reports 0 on a CRLF file while `file` correctly reports
CRLF — trust `file`.

**Removing C blocks.** Prefer brace matching or anchored searches over multi-line
regex; a non-greedy body pattern will happily span several definitions. When
walking backwards over a preceding comment, **scan backwards** — a forward regex
anchored at the end will match from the top of the file and delete everything in
between.

**Measuring size.** Parse the map file, not the binary, and take
`build/<app>.map` **from the `Linker script and memory map` marker onward**.
Everything before that marker is discarded input sections and will inflate every
archive several-fold. Do not assume a feature is application-only either:
`libdisplay.a` was 67.4 KB of *recovery*.

## Load-bearing things that look removable

| path | why it must stay |
| --- | --- |
| `components/_override/` | Replaces IDF 4.3's `esp32/i2s.c`. The guard is `IDF_VERSION_MINOR LESS 4`, true on 4.3.x, so it is live — `reconfigure` prints `!! overriding esp32/i2s.c !!`. Removing it breaks I²S audio. |
| `components/esp_http_server/` | Rebuilds IDF's HTTP server against a local `osal.h` shadowing the stock one via `PRIV_INCLUDE_DIRS "."`. The web UI needs it. |
| `version.txt` | IDF's `project.cmake` reads it into `PROJECT_VER`. |
| `generate_debug_scripts.cmake` | Runs from the top-level `CMakeLists.txt` on every build. |
| `sdkconfig.defaults` (root) | IDF reads it automatically; it is the effective config. |
| `partitions.csv` | The real partition table input. |
| `spi_config` (NVS key) | Looks display-only, is not — `services.c` still initialises the SPI bus for GPIO expanders. `actrls_config` likewise is still read by `esp_app_main.c`. |

## Flashing

Write only the two application partitions. This leaves `nvs` and `settings`
alone, so configuration and credentials survive, and it does not touch `otadata`,
so the device boots straight back into the application:

```sh
esptool.py -p <port> -b 460800 --before default_reset --after hard_reset --chip esp32 \
  write_flash --flash_mode dio --flash_size detect --flash_freq 80m \
  0x10000 build/recovery.bin 0x150000 build/squeezelite.bin
```

- **Never run `erase_flash`.** It wipes the settings partition, WiFi credentials
  included.
- A **full** flash rewrites `otadata`, which resets boot selection to factory, so
  the device comes up in recovery. Restore `otadata` from a backup (bytes
  `0xD000`–`0xF000`) to get back to the application.
- Back up before anything unusual: a full 4 MB read takes about 100 seconds and
  makes the change reversible.

Verify configuration survived by reading NVS out of the pre-flash backup and
diffing it against `GET /config.json` afterwards, rather than assuming.

## Diagnostics

Logging is off by default. The `telnet_enable` NVS key takes `Y`, `X` or `D`:

- `Y` — telnet only; serial output stops at `***Redirecting log output to telnet`
- `D` — telnet **plus** a mirror to UART

Use `D` for anything network-related: a telnet session dies exactly when the WiFi
drops, and the ring buffer silently discards everything once full.

**The console does not accept input over UART, only over telnet** (port 23), even
though `platform_console.c` adds `uart_queue` to the stdin queue set. Commands
typed on serial are silently ignored. A minimal client that strips IAC
negotiation is enough; libtelnet negotiates options on connect, so raw `nc` shows
binary noise.

Useful console commands: `free`, `heap`, `tasks`, `nvs_get`, `nvs_set`,
`restart`, `restart_ota`, `recovery`.

### Dropouts

Every audible gap and its likely causes are counted by `components/tools/diag.c`
and served by `GET /diag.json`: buffer underruns, late I2S writes, sync
corrections, stream stalls, WiFi and server drops. `diag.h` documents each event
and its two values. The device keeps the last 256 events, in RAM only, so record
them from another machine:

```bash
python tools/diag_collect.py <speaker> [<speaker> ...]   # appends to diag-logs/
python tools/diag_collect.py --summary
```

`diag_event()` is called from the output task: it must never log, block or allocate.

WiFi modem sleep delays everything the server sends by up to a beacon interval
(about 100 ms). Music Assistant 2.10 corrects a player that runs ahead with a
pause plus "resume at time X", often under 40 ms ahead, so with sleep on most of
those arrive too late and do nothing (`sync_late`). Sleep is therefore off, except
when Bluetooth is enabled: the radio is shared and ESP-IDF does not allow it. The
choice is made once at boot by `network_wifi_apply_power_save()`.

## Conventions

- Match the surrounding code's style; the C is upstream's and does not follow a
  modern formatter.
- Verify claims against the tree rather than assuming — several "obviously dead"
  things here are not (see the table above).
- When removing a feature, fix its callers rather than stubbing them out.
- Measure before and after any size or performance change, and say what the
  numbers were.
