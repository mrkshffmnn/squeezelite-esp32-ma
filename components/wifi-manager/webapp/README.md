# Squeezelite-ESP32 web UI

Vite + Preact + TypeScript. No CSS framework, no jQuery.

## Build

```sh
npm install
npm run build
```

`npm run build` runs `vite build` and then `tools/embed.mjs`, which gzips
everything in `dist/` and regenerates three files the firmware build consumes:

| file | purpose |
| --- | --- |
| `webapp.cmake` | one `target_add_binary_data()` per embedded file |
| `webpack.c` | the `resource_lookups` / `resource_map_start` / `resource_map_end` tables |
| `webpack.h` | declarations, included by `http_server_handlers.c` |

`dist/` is committed. The ESP-IDF build embeds from it and never runs npm, so a
UI change is not in the firmware until you rebuild here and commit the result.
When the content hashes change, run `idf.py reconfigure` before `idf.py build` —
CMake globs the source list at configure time.

The generated files keep the names `webpack.c` / `webpack.h` from the previous
webpack-based toolchain on purpose: the C side does `#include "webapp/webpack.h"`
and wifi-manager's `CMakeLists.txt` globs `SRC_DIRS webapp`, so keeping the names
means the UI can be replaced without touching any C.

## Develop

```sh
npm run dev                                     # mock data, no hardware needed
VITE_DEVICE=http://192.168.1.42 npm run dev     # proxy the JSON endpoints to a real device
```

`mock/` holds a sample payload for every GET endpoint.

## What the firmware constrains

Three things in `wifi_manager_http_server.c` and `http_server_handlers.c` shape
the Vite config; changing them here without changing the C will break serving:

- Only `/css/*`, `/js/*`, `/icons*` and `/favicon*` reach the static resource
  handler, so build output goes to `js/` and `css/`, not Vite's default `assets/`.
- `resource_get_index()` matches with `strstr(entry, requested)`, not equality.
  That is why a request for `/js/index.<hash>.js` finds the stored
  `/js/index.<hash>.js.gz` entry.
- `target_add_binary_data()` derives its symbol names from the file's basename
  with every non-alphanumeric character replaced by `_`. `tools/embed.mjs`
  reproduces that exactly.

## HTTP contract

```
GET    /ap.json /scan.json /config.json /status.json /messages.json /commands.json
POST   /commands.json /config.json /connect.json
       /reboot.json /reboot_ota.json /recovery.json /flash.json
DELETE /connect.json
```

`POST /config.json` takes `{"config": {"<key>": {"type": 33, "value": "..."}}}`
and stores each key independently, which is what makes per-field saving possible.
`fwurl` is intercepted rather than stored: it starts an OTA.

## Layout

One scrolling page. A sticky header shows live state polled from `status.json`;
below it are Player, Network, Sound, Hardware, Firmware, Restart, Log, All
settings and About.

Player name and server are edited as ordinary fields but live inside the
`autoexec1` command line — `src/cmdline.ts` swaps a single flag and leaves the
rest of the line untouched.

Light and dark both work, following `prefers-color-scheme` with a manual
override persisted in `localStorage` and applied before first paint.
