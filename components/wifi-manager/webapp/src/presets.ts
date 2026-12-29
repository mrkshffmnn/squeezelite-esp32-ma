// Board presets, embedded rather than fetched.
//
// The old UI pulled these from a GitHub gist at runtime, which meant hardware
// setup needed working internet in the browser -- exactly what you do not have
// when the device is sitting on its own SoftAP because WiFi is not configured
// yet. The list is under 2 KB, so it ships with the firmware instead.
//
// Source: https://gist.github.com/sle118/dae585e157b733a639c12dc70f0910c5
//
// Two things were changed on the way in. Keys this firmware no longer honours
// are stripped, and each preset carries how well it is actually supported after
// the component removals. Checked against the tree rather than assumed:
// spi_config stays because services.c still initialises the SPI bus for GPIO
// expanders, and actrls_config stays because esp_app_main.c still reads it.
// What was dropped: target (targets/muse removed), batt_config (battery service
// removed), display_config (display removed).

export type Support = 'supported' | 'partial' | 'unsupported';

export interface Preset {
  name: string;
  support: Support;
  /** Why it is less than fully supported. Empty when support is 'supported'. */
  note: string;
  /** Keys stripped from the upstream preset because this firmware ignores them. */
  dropped: string[];
  config: Record<string, string>;
}

export const PRESETS: Preset[] = [
  {
    "name": "ESP32A1S Old Model config 1 (AC101)",
    "support": "supported",
    "note": "",
    "dropped": [],
    "config": {
      "board_model": "ESP32-A1s",
      "dac_config": "model=AC101,bck=27,ws=26,do=25,di=35,sda=33,scl=32",
      "dac_controlset": "",
      "set_GPIO": "21=amp,22=green:0,39=jack:0",
      "spdif_config": ""
    }
  },
  {
    "name": "ESP32A1S V2.2+ variant 1 (ES8388)",
    "support": "supported",
    "note": "",
    "dropped": [],
    "config": {
      "board_model": "ESP32-A1s",
      "dac_config": "model=ES8388,bck=27,ws=25,do=26,sda=33,scl=32,di=35,i2c=16",
      "dac_controlset": "",
      "set_GPIO": "21=amp,22=green:0,39=jack:0",
      "spdif_config": ""
    }
  },
  {
    "name": "ESP32A1S V2.2+ variant 2 (ES8388)",
    "support": "supported",
    "note": "",
    "dropped": [],
    "config": {
      "board_model": "ESP32-A1s",
      "dac_config": "model=ES8388,bck=5,ws=25,do=26,sda=18,scl=23,i2c=16",
      "dac_controlset": "",
      "set_GPIO": "21=amp,22=green:0,39=jack:0",
      "spdif_config": ""
    }
  },
  {
    "name": "Squeezeamp",
    "support": "partial",
    "note": "Battery monitoring will not work; everything else applies.",
    "dropped": [
      "batt_config",
      "target"
    ],
    "config": {
      "board_model": "SqueezeAmp",
      "dac_config": "model=TAS57xx,bck=33,ws=25,do=32,sda=27,scl=26,mute=14:0",
      "dac_controlset": "",
      "set_GPIO": "12=green,13=red,34=jack,2=spkfault",
      "spdif_config": "bck=33,ws=25,do=15"
    }
  },
  {
    "name": "T-WATCH2020 V1 by LilyGo",
    "support": "partial",
    "note": "Audio only -- the display is not supported by this firmware.",
    "dropped": [
      "display_config"
    ],
    "config": {
      "board_model": "T-Watch",
      "dac_config": "model=I2S,bck=26,ws=25,do=33,i2c=53,sda=21,scl=22",
      "dac_controlset": "{\"init\":[{\"reg\":18,\"val\":255}],\"poweron\":[{\"reg\":18,\"val\":64,\"mode\":\"or\"}],\"poweroff\":[{\"reg\":18,\"val\":191,\"mode\":\"and\"}]}",
      "set_GPIO": "",
      "spi_config": "dc=27,data=19,clk=18",
      "spdif_config": ""
    }
  },
  {
    "name": "T-WATCH2020 V2 by LilyGo",
    "support": "partial",
    "note": "Audio only -- the display is not supported by this firmware.",
    "dropped": [
      "display_config"
    ],
    "config": {
      "board_model": "T-Watch",
      "dac_config": "model=I2S,bck=26,ws=25,do=33,i2c=106,sda=21,scl=22",
      "dac_controlset": "{\"init\":[{\"reg\":18,\"val\":255}],\"poweron\":[{\"reg\":18,\"val\":64,\"mode\":\"or\"}],\"poweroff\":[{\"reg\":18,\"val\":191,\"mode\":\"and\"}]}",
      "set_GPIO": "",
      "spi_config": "dc=27,data=19,clk=18",
      "spdif_config": ""
    }
  },
  {
    "name": "ESPMUSE LUXE Speaker",
    "support": "unsupported",
    "note": "The muse target was removed from this fork, so this board is not supported.",
    "dropped": [
      "batt_config",
      "target"
    ],
    "config": {
      "board_model": "ESPMUSE LUXE",
      "dac_config": "model=I2S,bck=5,ws=25,do=26,di=35,i2c=16,sda=18,scl=23,mck",
      "dac_controlset": "{\"init\":[{\"reg\":25,\"val\":0}]}",
      "actrls_config": "[{\"gpio\":12,\"pull\":true,\"debounce\":40,\"normal\":{\"pressed\":\"ACTRLS_TOGGLE\"},\"longpress\":{\"pressed\":\"ACTRLS_POWER\"}}]",
      "set_GPIO": "21=amp,22=green:0,34=jack:0"
    }
  }
];
