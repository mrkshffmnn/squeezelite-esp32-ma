#!/usr/bin/env python3
"""Record the diagnostics of one or more speakers, and summarise recordings.

    python tools/diag_collect.py speaker-a.local speaker-b.local
    python tools/diag_collect.py --summary

Recording polls GET /diag.json and appends to diag-logs/<host>-<date>.jsonl until
stopped with Ctrl+C. The device only keeps its last 256 events and loses them on a
restart, so leave this running to have the history. Standard library only.

Every line has "t" (UTC, ISO 8601) and "kind":
    sample   one poll. connect_ms is the time to open a TCP connection, i.e. how long
             the speaker takes to react to something arriving over WiFi.
    event    something from the device's own event list, at the time it happened
    offline / online / reboot    seen from here
"""
import argparse
import collections
import datetime as dt
import http.client
import json
import pathlib
import socket
import sys
import threading
import time

PORT = 80
TIMEOUT = 5
# audible, or a likely reason for something audible
NOTABLE = {"wifi_down", "wifi_beacon", "server_down", "server_gap", "send_fail", "stream_stall",
           "decode_error", "underrun", "i2s_late", "sync_skip", "sync_late"}
EXPLAIN = {
    "underrun": "ms of silence, bytes still in stream buffer",
    "i2s_late": "ms between writes, ms covered by DMA",
    "sync_skip": "ms of audio dropped by a sync correction",
    "sync_late": "sync pause arrived too late (ms), ms since pause",
    "stream_stall": "ms without audio data, bytes left in stream buffer",
    "server_gap": "ms without a message from the server",
    "wifi_down": "WiFi disconnect reason",
    "server_down": "server connection lost after this many seconds",
}
print_lock = threading.Lock()


def say(text):
    with print_lock:
        print(text, flush=True)


def iso(timestamp):
    return dt.datetime.fromtimestamp(timestamp, dt.timezone.utc).isoformat(timespec="milliseconds")


def fetch(host, since):
    """Return (diag, connect_ms, time the answer describes)."""
    # resolve first: a slow name lookup says nothing about the speaker
    address = socket.getaddrinfo(host, PORT, socket.AF_INET, socket.SOCK_STREAM)[0][4][0]
    connection = http.client.HTTPConnection(address, PORT, timeout=TIMEOUT)
    try:
        start = time.perf_counter()
        connection.connect()
        connect_ms = (time.perf_counter() - start) * 1000
        connection.request("GET", f"/diag.json?since={since}")
        response = connection.getresponse()
        now = time.time()
        body = response.read()
        if response.status != 200:
            raise RuntimeError(f"HTTP {response.status}, is the firmware recent enough?")
        return json.loads(body), connect_ms, now
    finally:
        connection.close()


class Recorder:
    def __init__(self, host, folder, interval):
        self.host, self.folder, self.interval = host, folder, interval
        self.boot, self.next, self.online = None, 0, None
        self.resume()

    def resume(self):
        """Carry on after the last event on file, so a restart records nothing twice."""
        files = sorted(self.folder.glob(f"{self.host}-????????.jsonl"))
        for path in reversed(files[-2:]):
            for row in reversed(list(read(path))):
                if row["kind"] == "sample":
                    self.boot, self.next = row["boot"], row["next"]
                    return

    def write(self, rows):
        path = self.folder / f"{self.host}-{dt.datetime.now(dt.timezone.utc):%Y%m%d}.jsonl"
        with path.open("a", encoding="utf-8") as file:
            file.writelines(json.dumps(row, separators=(",", ":")) + "\n" for row in rows)

    def poll(self):
        diag, connect_ms, now = fetch(self.host, self.next)
        rows = []
        if self.online is False:
            rows.append({"t": iso(now), "kind": "online"})
            say(f"{self.host}: back online")
        if diag["boot"] != self.boot:
            if self.boot is not None:
                rows.append({"t": iso(now), "kind": "reboot", "reset": diag["reset"]})
                say(f"{self.host}: restarted, reason: {diag['reset']}")
            self.boot = diag["boot"]
            if self.next:
                # sequence numbers start over, fetch this boot's events from the first
                self.next = 0
                diag, connect_ms, now = fetch(self.host, 0)
        while True:
            for seq, ms, name, v1, v2 in diag["events"]:
                when = now - (diag["uptime_ms"] - ms) / 1000
                rows.append({"t": iso(when), "kind": "event", "seq": seq, "type": name, "v1": v1, "v2": v2})
                if name in NOTABLE:
                    clock = dt.datetime.fromtimestamp(when).strftime("%d.%m. %H:%M:%S")
                    say(f"{clock}  {self.host}: {name} {v1} {v2}  ({EXPLAIN.get(name, '')})")
            self.next = diag["next"]
            if not diag["more"]:
                break
            diag, _, now = fetch(self.host, self.next)
        sample = {k: v for k, v in diag.items() if k not in ("events", "more")}
        rows.append({"t": iso(now), "kind": "sample", "connect_ms": round(connect_ms, 1), **sample})
        self.write(rows)
        self.online = True

    def run(self):
        while True:
            started = time.monotonic()
            try:
                self.poll()
            except (OSError, http.client.HTTPException, ValueError, KeyError, RuntimeError) as error:
                if self.online is not False:
                    self.write([{"t": iso(time.time()), "kind": "offline", "error": str(error)}])
                    say(f"{self.host}: no answer ({error})")
                self.online = False
            time.sleep(max(1, self.interval - (time.monotonic() - started)))


def read(path):
    with path.open(encoding="utf-8") as file:
        for line in file:
            try:
                yield json.loads(line)
            except ValueError:
                pass    # cut off while writing


def percentile(values, share):
    values = sorted(values)
    return values[min(len(values) - 1, int(len(values) * share))]


def summary(folder):
    hosts = collections.defaultdict(list)
    for path in sorted(folder.glob("*-????????.jsonl")):
        hosts[path.stem[:-9]].extend(read(path))
    if not hosts:
        sys.exit(f"No recordings in {folder}")
    for host, rows in hosts.items():
        samples = [r for r in rows if r["kind"] == "sample"]
        events = [r for r in rows if r["kind"] == "event"]
        counts = collections.Counter(r["type"] for r in events)
        total = collections.Counter()
        for r in events:
            total[r["type"]] += r["v1"]
        print(f"\n{host}   {rows[0]['t'][:16]} to {rows[-1]['t'][:16]} UTC")
        if samples:
            connect = [r["connect_ms"] for r in samples]
            sleep = {r["wifi"]["sleep"] for r in samples}
            rssi = [r["wifi"]["rssi"] for r in samples if "rssi" in r["wifi"]]
            low = [r["play"]["out_ms_min"] for r in samples if r["play"]["out_ms_min"] >= 0]
            print(f"  WiFi sleep         {' and '.join('on' if s else 'off' for s in sorted(sleep))}")
            print(f"  Reaction time      median {percentile(connect, .5):.0f} ms, 95% {percentile(connect, .95):.0f} ms, max {max(connect):.0f} ms")
            if rssi:
                print(f"  Signal             {min(rssi)} to {max(rssi)} dBm")
            if low:
                print(f"  Audio buffer low   {min(low)} ms (typically {percentile(low, .5)} ms)")
            print(f"  Free memory low    {min(r['heap']['int_min'] for r in samples) // 1024} KB internal")
        print(f"  Went offline       {sum(r['kind'] == 'offline' for r in rows)}x, restarted {sum(r['kind'] == 'reboot' for r in rows)}x")
        print(f"  Silence (underrun) {counts['underrun']}x, {total['underrun']} ms")
        print(f"  Sync skipped audio {counts['sync_skip']}x, {total['sync_skip']} ms")
        print(f"  Sync pauses        {counts['sync_pause']} worked, {counts['sync_late']} arrived too late")
        others = {k: v for k, v in counts.items() if k in NOTABLE - {"underrun", "sync_skip", "sync_late"}}
        print(f"  Other              {', '.join(f'{k} {v}x' for k, v in sorted(others.items())) or 'nothing'}")
        hours = collections.Counter(r["t"][:13] for r in events if r["type"] in ("underrun", "sync_skip", "i2s_late"))
        if hours:
            print("  Worst hours (UTC)  " + ", ".join(f"{h[5:].replace('T', ' ')}h: {n}" for h, n in hours.most_common(3)))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("host", nargs="*", help="address or name of a speaker")
    parser.add_argument("--out", type=pathlib.Path, default=pathlib.Path("diag-logs"), help="folder (default: diag-logs)")
    parser.add_argument("--interval", type=float, default=10, help="seconds between polls (default: 10)")
    parser.add_argument("--summary", action="store_true", help="summarise what was recorded and exit")
    args = parser.parse_args()
    if args.summary:
        return summary(args.out)
    if not args.host:
        parser.error("name at least one speaker")
    args.out.mkdir(parents=True, exist_ok=True)
    for host in args.host:
        threading.Thread(target=Recorder(host, args.out, args.interval).run, daemon=True).start()
    say(f"Recording {', '.join(args.host)} to {args.out.resolve()}, Ctrl+C to stop")
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
