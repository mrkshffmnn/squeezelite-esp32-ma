/*
 * Playback and connection diagnostics, see diag.h
 *
 * The output task calls in here, so nothing blocks, allocates or logs: a log line
 * mirrored to the UART takes milliseconds and would cause what it reports.
 */
#include <string.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_attr.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "diag.h"

#define RING_SIZE           256
#define WINDOW_MS           10000
#define ARM_LEVEL_MS        500     // buffer must have been this full before empty counts
#define LATE_EVENT_MS       1000    // at most one I2S_LATE event per second, all are counted
#define SERVER_GAP_MS       10000   // the server sends a heartbeat every few seconds
#define STREAM_GAP_MS       2000

static const char * const diag_names[] = {
	"boot", "wifi_up", "wifi_down", "wifi_beacon", "server_up", "server_down",
	"server_gap", "send_fail", "stream_start", "stream_end", "stream_stall",
	"decode_error", "play_start", "underrun", "i2s_late", "sync_skip",
	"sync_pause", "sync_late",
};
_Static_assert(sizeof(diag_names) / sizeof(*diag_names) == DIAG_TYPES, "diag_names out of step with diag_type_t");

static EXT_RAM_ATTR diag_event_t ring[RING_SIZE];
static diag_stats_t stats = { .out_ms_min = -1, .stream_bytes_min = -1 };
static portMUX_TYPE lock = portMUX_INITIALIZER_UNLOCKED;

static inline int64_t now_ms(void) {
	return esp_timer_get_time() / 1000;
}

const char *diag_name(diag_type_t type) {
	return type < DIAG_TYPES ? diag_names[type] : "?";
}

static void add(diag_type_t type, int32_t v1, int32_t v2, bool record) {
	int64_t now = now_ms();

	portENTER_CRITICAL(&lock);
	stats.count[type]++;
	if (type == DIAG_UNDERRUN) stats.underrun_ms += v1;
	else if (type == DIAG_SYNC_SKIP) stats.skip_ms += v1;
	if (record) {
		diag_event_t *event = ring + stats.next_seq % RING_SIZE;
		event->seq = stats.next_seq++;
		event->ms = now;
		event->type = type;
		event->v1 = v1;
		event->v2 = v2;
	}
	portEXIT_CRITICAL(&lock);
}

void diag_event(diag_type_t type, int32_t v1, int32_t v2) {
	add(type, v1, v2, true);
}

void diag_output(bool running, bool expected, uint32_t rate, uint32_t frames, uint32_t stream_bytes) {
	// only ever called from the output task
	static bool armed;
	static int64_t empty_since, window_start;
	static uint32_t empty_stream;
	static int32_t low_out = -1, low_stream = -1;
	int64_t now = now_ms();
	uint32_t out_ms = rate ? (uint64_t) frames * 1000 / rate : 0;

	// a gap ends when audio is back, when playback stops or when none is due anymore
	if (empty_since && (frames || !running || !expected)) {
		add(DIAG_UNDERRUN, now - empty_since, empty_stream, true);
		empty_since = 0;
	}

	if (!running) armed = false;
	else if (out_ms >= ARM_LEVEL_MS) armed = true;

	if (armed && expected && !frames && !empty_since) {
		empty_since = now;
		empty_stream = stream_bytes;
	}

	// levels are only meaningful once filled, and drop naturally at the end of a stream
	if (armed && expected) {
		if (low_out < 0 || out_ms < low_out) low_out = out_ms;
		if (low_stream < 0 || stream_bytes < low_stream) low_stream = stream_bytes;
	}

	stats.running = running;
	stats.rate = rate;
	stats.out_ms = out_ms;
	stats.stream_bytes = stream_bytes;

	if (now - window_start >= WINDOW_MS) {
		stats.out_ms_min = low_out;
		stats.stream_bytes_min = low_stream;
		low_out = low_stream = -1;
		window_start = now;
	}
}

void diag_i2s_gap(uint32_t gap_ms, uint32_t depth_ms) {
	static int64_t last;

	if (gap_ms > stats.i2s_gap_max) stats.i2s_gap_max = gap_ms;
	if (gap_ms < depth_ms) return;

	int64_t now = now_ms();
	bool record = !last || now - last >= LATE_EVENT_MS;
	if (record) last = now;
	add(DIAG_I2S_LATE, gap_ms, depth_ms, record);
}

void diag_server_gap(uint32_t gap_ms) {
	if (gap_ms > stats.server_gap_max) stats.server_gap_max = gap_ms;
	if (gap_ms >= SERVER_GAP_MS) add(DIAG_SERVER_GAP, gap_ms, 0, true);
}

void diag_stream_gap(uint32_t gap_ms, uint32_t stream_bytes) {
	if (gap_ms > stats.stream_gap_max) stats.stream_gap_max = gap_ms;
	if (gap_ms >= STREAM_GAP_MS) add(DIAG_STREAM_STALL, gap_ms, stream_bytes, true);
}

void diag_get_stats(diag_stats_t *out) {
	portENTER_CRITICAL(&lock);
	if (!stats.boot_id) stats.boot_id = esp_random() | 1;
	*out = stats;
	portEXIT_CRITICAL(&lock);
}

bool diag_get_event(uint32_t since, diag_event_t *event) {
	bool found = false;

	portENTER_CRITICAL(&lock);
	uint32_t oldest = stats.next_seq > RING_SIZE ? stats.next_seq - RING_SIZE : 0;
	if (since < oldest) since = oldest;
	if (since < stats.next_seq) {
		*event = ring[since % RING_SIZE];
		found = true;
	}
	portEXIT_CRITICAL(&lock);

	return found;
}
