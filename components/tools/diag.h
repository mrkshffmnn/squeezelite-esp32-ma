/*
 * Playback and connection diagnostics.
 *
 * Counts everything that can be heard as a dropout, and keeps the most recent
 * occurrences in a ring so they can be lined up with what was heard. Served by
 * GET /diag.json (see http_server_handlers.c). Lives in "tools" because both the
 * network and the audio side feed it, and recovery links it without any audio.
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Order must match diag_names[] in diag.c. The two values of each event: */
typedef enum {
	DIAG_BOOT,          // esp_reset_reason_t, 1 when running recovery
	DIAG_WIFI_UP,       // channel, -
	DIAG_WIFI_DOWN,     // wifi_err_reason_t, -
	DIAG_WIFI_BEACON,   // beacons lost, about to drop: -, -
	DIAG_SERVER_UP,     // -, -
	DIAG_SERVER_DOWN,   // seconds the connection had lasted, -
	DIAG_SERVER_GAP,    // ms without any message from the server, -
	DIAG_SEND_FAIL,     // errno, bytes not sent
	DIAG_STREAM_START,  // codec character, -
	DIAG_STREAM_END,    // disconnect_code (0 = normal), kB received
	DIAG_STREAM_STALL,  // ms without audio data, bytes left in stream buffer
	DIAG_DECODE_ERROR,  // -, -
	DIAG_PLAY_START,    // ms between command arrival and requested start, -
	DIAG_UNDERRUN,      // ms of silence, bytes in stream buffer when it started
	DIAG_I2S_LATE,      // ms between two writes, ms the DMA buffer can cover
	DIAG_SYNC_SKIP,     // ms of audio dropped, -
	DIAG_SYNC_PAUSE,    // ms still to wait when the command arrived, ms since pause
	DIAG_SYNC_LATE,     // same, but the requested time had already passed (<= 0)
	DIAG_TYPES
} diag_type_t;

typedef struct {
	uint32_t seq;
	int64_t ms;         // since boot
	diag_type_t type;
	int32_t v1, v2;
} diag_event_t;

typedef struct {
	uint32_t boot_id;               // random, tells two boots apart
	uint32_t next_seq;
	uint32_t count[DIAG_TYPES];
	uint32_t underrun_ms, skip_ms;  // totals since boot
	uint32_t i2s_gap_max, server_gap_max, stream_gap_max;   // ms, since boot
	// output task: state now, and the lowest levels of the last complete window
	bool running;
	uint32_t rate, out_ms, stream_bytes;
	int32_t out_ms_min, stream_bytes_min;                   // -1 = not playing
} diag_stats_t;

const char *diag_name(diag_type_t type);

void diag_event(diag_type_t type, int32_t v1, int32_t v2);

/* Called by the output task on every block. "expected" is true when there should
   be audio, i.e. the decoder is still running. */
void diag_output(bool running, bool expected, uint32_t rate, uint32_t frames, uint32_t stream_bytes);
void diag_i2s_gap(uint32_t gap_ms, uint32_t depth_ms);
void diag_server_gap(uint32_t gap_ms);
void diag_stream_gap(uint32_t gap_ms, uint32_t stream_bytes);

void diag_get_stats(diag_stats_t *stats);

/* Copies the oldest retained event with seq >= since. False when there is none. */
bool diag_get_event(uint32_t since, diag_event_t *event);

#ifdef __cplusplus
}
#endif
