# squeezelite-esp32-ma

A trimmed fork of [squeezelite-esp32](https://github.com/sle118/squeezelite-esp32)
for AI-Thinker ESP32-A1S speakers, running as synchronised
[slimproto](https://github.com/Logitech/slimserver) players against
[Music Assistant](https://music-assistant.io/) or Logitech Media Server.

The focus is reliable Music Assistant multi-room playback. It fixes a WiFi
reconnection lockup, removes the features this hardware cannot
use, and replaces the web interface. Everything else is upstream's work.

> **Looking for the full-featured firmware?** Use
> [sle118/squeezelite-esp32](https://github.com/sle118/squeezelite-esp32). It
> supports displays, AirPlay, Spotify Connect and a dozen boards. This fork
> deliberately removes all of that.

---

## Contents

- [Motivation](#motivation)
- [Features](#features)
- [What was removed](#what-was-removed)
- [Web interface](#web-interface)
- [Building](#building)
- [Flashing](#flashing)
- [Configuration](#configuration)
- [Repository layout](#repository-layout)
- [Contributing](#contributing)
- [Credits](#credits)
- [Licence](#licence)

---

## Motivation

**Reconnection was unreliable.** When WiFi association dropped, a unit would
transition into its configuration access point, stop retrying the saved network,
and stay there until it was power-cycled. The root cause was an enumerator from
one state-machine root indexing another root's state array — in bounds, wrong
state, and silent, because no compiler warning catches it. Five further defects
sat on the same path, including a `uint16_t` truncation that capped the retry
backoff at roughly ten seconds instead of ten minutes.

That lockup is fixed, and recovery was confirmed on hardware across a real outage
on an earlier build of this fork. Connection stability in general is still being
worked on.

**The rest was weight.** These speakers have no display, no LED strip and no
battery, and do not need AirPlay or Spotify. Carrying that code left the recovery
partition 99.2% full — 9.7 KB of headroom for the image whose job is to reflash
the device when something goes wrong.

| | upstream | this fork |
| --- | ---: | ---: |
| recovery partition | 1270.3 KB · 99.2% full | **1029.6 KB · 80.4% full** |
| application partition | 2037.2 KB · 75.8% full | **1822.5 KB · 67.8% full** |
| embedded web interface | 120.4 KB | **22.7 KB** |

---

## Features

- Synchronised multi-room playback over slimproto
- Bluetooth receiver — anything that can send audio over Bluetooth can pair with
  it and play
- I²S output through the ES8388 codec
- FLAC, MP3, Opus, Vorbis and AAC decoding
- A web interface for setup, live status, firmware updates and diagnostics
- A recovery image with OTA, so a failed update is not fatal

---

## What was removed

None of this was removed because it was bad — only because this hardware cannot
use it.

<details>
<summary><b>Streaming protocols</b></summary>

- AirPlay — the entire `raop` component
- Spotify Connect — the `spotify` component (cspot) and its console command

</details>

<details>
<summary><b>Display support</b></summary>

- Every panel driver: ILI9341, SH1106, SH1122, SSD1306, SSD1322, SSD132x,
  SSD1351, SSD1675, ST77xx
- The GDS graphics core — drawing, text, image and font handling, and the I²C and
  SPI interface layers
- All 13 bundled fonts
- `tjpgd`, the JPEG decoder, which only the display used
- `squeezelite/displayer.c` — 1410 lines of LMS display protocol
- The `display` console command

</details>

<details>
<summary><b>Other hardware support</b></summary>

- LED VU strip — the `led_strip` component and its `ledvu` console command
- Battery monitoring — `services/battery.c`, the sleep-on-low-battery chain, and
  the `Voltage` field in `status.json`
- Ethernet — `network_ethernet.c` and the DM9051, LAN8720 and W5500 PHY drivers
- Per-board target code — the `targets` component
- `esp-dsp`
- The interactive i2c console commands. Unreferenced, so the linker discards
  them; the source remains in the tree.

</details>

<details>
<summary><b>Build and repository</b></summary>

- The legacy make build — `Makefile`, `Makefile_std.mk` and fourteen
  `component.mk` files
- Eclipse project files, GitHub Actions CI, and the Docker build
- The LMS server plugin, bundled server certificates, and the test directory
- `sdkconfig` variants for boards this fork does not target

</details>

Since the upstream baseline: **3,515 files and roughly 665,000 lines removed.**

---

## Web interface

Rewritten on Vite, Preact and TypeScript with no CSS framework, replacing a
webpack 4 stack built on jQuery and Bootstrap that could no longer be installed
on a current Node release.

- Four tabs — Dashboard, Settings, Hardware, System — reflected in the URL hash
- Collapsible cards that remember their state
- Live status polling, backing off when the tab is hidden or the device stops
  answering
- **Per-field saving.** Each field commits on blur with its own
  unsaved / saving / saved / failed badge, because the firmware stores each
  configuration key independently
- Board presets, annotated with how well each survives the component removals
- Light and dark themes, following the system preference with a manual override

Player name, server address and the DAC pin assignments are presented as ordinary
labelled fields even though each lives inside a packed configuration string, so a
typo can no longer take a speaker off the network.

The interface is built separately and its output committed; the firmware build
embeds `dist/` and never runs npm.

```sh
cd components/wifi-manager/webapp
npm install && npm run build
```

See [the web interface README](components/wifi-manager/webapp/README.md) for the
build contract and development server.

---

## Building

Requires **ESP-IDF v4.3.x**. Do not migrate to 5.x — this tree depends on 4.3
behaviour, including an override of the IDF I²S driver.

```sh
idf.py -DBUILD_NUMBER=lean build
```

`-DBUILD_NUMBER` is required; it becomes `CUSTOM_VERSION` and reaches the
slimproto handshake. Run `idf.py reconfigure` after adding source files or
rebuilding the web interface — CMake globs sources at configure time.

---

## Flashing

Write only the two application partitions. This leaves `nvs` and `settings`
untouched, so configuration and WiFi credentials survive, and it does not disturb
`otadata`, so the device boots straight back into the application:

```sh
esptool.py -p <port> -b 460800 --before default_reset --after hard_reset --chip esp32 \
  write_flash --flash_mode dio --flash_size detect --flash_freq 80m \
  0x10000 build/recovery.bin 0x150000 build/squeezelite.bin
```

> [!WARNING]
> Never run `erase_flash`. It wipes the settings partition, WiFi credentials
> included. Back up first with
> `esptool.py -p <port> --chip esp32 read_flash 0 0x400000 backup.bin` — it takes
> about 100 seconds and makes the change reversible.

A **full** flash rewrites `otadata`, resetting boot selection to factory, so the
device comes up in recovery. Restore `otadata` from a backup (bytes
`0xD000`–`0xF000`) to return to the application.

Updates can also be applied over the air from the System tab, or by pointing the
device at a firmware URL.

---

## Configuration

All settings live in NVS and can be changed from the web interface, over the JSON
API, or from the telnet console.

```sh
curl -X POST -H "Content-Type: application/json" \
  -d '{"config":{"pollmx":{"type":33,"value":"60"}}}' \
  http://<device-ip>/config.json
```

Each key is stored independently, so a partial request updates only the keys it
names.

> [!NOTE]
> Changing a default in `defaultStringVals[]` does **not** affect a device that
> already has the key — which is every device past first boot. Existing units
> need an explicit write.

Logging is off by default. Set `telnet_enable` to `D` to enable the telnet
console on port 23 with a mirror to UART.

---

## Repository layout

```
components/
  wifi-manager/      network state machine, HTTP server, and web interface source
  squeezelite/       the player
  driver_bt/         Bluetooth sink
  codecs/            FLAC, MP3, Opus, Vorbis, AAC
  services/          GPIO, buttons, LEDs, audio controls
  platform_console/  telnet console and configuration commands
  _override/         replaces IDF 4.3's esp32/i2s.c — load-bearing
  esp_http_server/   rebuilds IDF's HTTP server against a local osal.h
main/                application entry and NVS defaults
build-scripts/       the sdkconfig seed for this board
partitions.csv       recovery 1280K · ota_0 2688K · settings 64K
AGENTS.md            architecture, procedures and known traps
```

---

## Contributing

This is a personal fork maintained for a specific set of speakers, so feature
requests are likely out of scope — upstream is the better home for those. Bug
reports and corrections are welcome.

Read [AGENTS.md](AGENTS.md) first. It documents the hard constraints, the build
contract between the web interface and the C code, and several traps that are not
visible from the source.

---

## Credits

This fork is maintained by **Markus Hoffmann**.

It exists only because of the work it is built on, and essentially all of the
firmware here is that work. The changes in this fork amount to a WiFi
reconnection fix, the removal of features this hardware cannot use, and a
replacement web interface. Everything underneath — the ESP32 port, the audio
pipeline, the slimproto implementation, the codecs, the OTA and recovery design —
comes from upstream.

### squeezelite-esp32

Copyright © 2020 **[philippe44](https://github.com/philippe44)**,
**[sle118](https://github.com/sle118)** and
**[daduke](https://github.com/daduke)**.

They built the ESP32 port: the audio pipeline, the I²S and codec drivers, the
Bluetooth sink and source, the multi-room synchronisation that makes these
speakers usable together, the dual-partition recovery and OTA scheme, and the
network manager whose state machine this fork merely repaired. philippe44 also
designed the [SqueezeAMP](https://github.com/philippe44/SqueezeAMP) hardware
alongside it.

### squeezelite

Copyright © 2012–2015 **Adrian Smith**, 2015–2019 **Ralph Irving**.

The player itself, and the slimproto implementation that lets a music server
drive it.

---

## Licence

GPL v3, following squeezelite. See [LICENSE](LICENSE) and the licence headers in
`components/squeezelite/`.
