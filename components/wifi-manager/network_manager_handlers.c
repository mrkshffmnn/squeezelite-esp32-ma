#ifdef NETWORK_HANDLERS_LOG_LEVEL
#define LOG_LOCAL_LEVEL NETWORK_HANDLERS_LOG_LEVEL
#endif
#include "network_manager.h"
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "network_status.h"
#include "network_wifi.h"

#include "dns_server.h"
#include "esp_log.h"
#include "esp_system.h"
#include "freertos/FreeRTOS.h"
#include "platform_esp32.h"

#include "esp_netif.h"
#include "freertos/task.h"

#include "cJSON.h"
#include "cmd_system.h"
#include "esp_app_format.h"

#include "esp_event.h"
#include "esp_ota_ops.h"
#include "esp_wifi.h"
#include "esp_wifi_types.h"
#include "lwip/api.h"
#include "lwip/err.h"
#include "lwip/ip4_addr.h"
#include "lwip/netdb.h"
#include "mdns.h"
#include "messaging.h"

#include "platform_config.h"
#include "trace.h"

#include "accessors.h"
#include "esp_err.h"
#include "tools.h"
#include "http_server_handlers.h"
#include "network_manager.h"

static const char TAG[]="network_handlers";

EXT_RAM_ATTR static state_t network_states[TOTAL_NM_STATE];
EXT_RAM_ATTR static state_t Wifi_Active_State[TOTAL_WIFI_ACTIVE_STATE];
EXT_RAM_ATTR static state_t Wifi_Configuring_State[TOTAL_WIFI_CONFIGURING_STATE];

static state_machine_result_t local_traverse_state(state_machine_t* const state_machine,
                                                   const state_t* const target_state, const char * caller) ;
static state_machine_result_t local_switch_state(state_machine_t* state_machine,
                                                 const state_t* const target_state, const char * caller);
void network_execute_cb(state_machine_t* const state_machine, const char * caller);
int get_root_id(const state_t *  state);
const state_t* get_root( const state_t* const state);

#define ADD_ROOT(name,...) ADD_ROOT_FORWARD_DECLARATION(name,...)
#define ADD_ROOT_LEAF(name,...) ADD_ROOT_LEAF_FORWARD_DECLARATION(name,...)
#define ADD_LEAF(name,...) ADD_LEAF_FORWARD_DECLARATION(name,...)
ALL_NM_STATE
ALL_WIFI_STATE(, )
ALL_WIFI_CONFIGURING_STATE(, )
#undef ADD_ROOT
#undef ADD_ROOT_LEAF
#undef ADD_LEAF

/*
 *  --------------------- Global variables ---------------------
 */
#define ADD_ROOT(NAME, CHILD) ADD_ROOT_(NAME, CHILD)
#define ADD_LEAF(NAME, PARENT, LEVEL) ADD_LEAF_(NAME, PARENT, LEVEL)
#define ADD_ROOT_LEAF(NAME) ADD_ROOT_LEAF_(NAME)

#define ADD_ROOT_(NAME, CHILD)         \
    [NAME] = {                         \
        .Handler = NAME##_handler,     \
        .Entry = NAME##_entry_handler, \
        .Exit = NAME##_exit_handler,   \
        .Level = 0,                    \
        .Parent = NULL,                \
        .Id = NAME,                    \
        .Node = CHILD,                 \
    },

#define ADD_ROOT_LEAF_(NAME)           \
    [NAME] = {                         \
        .Handler = NAME##_handler,     \
        .Entry = NAME##_entry_handler, \
        .Exit = NAME##_exit_handler,   \
        .Id = NAME,                    \
        .Parent = NULL,              \
    },

#define ADD_LEAF_(NAME, PARENT, LEVEL) \
    [NAME] = {                         \
        .Handler = NAME##_handler,     \
        .Entry = NAME##_entry_handler, \
        .Exit = NAME##_exit_handler,   \
        .Id = NAME,                    \
        .Level = LEVEL,                \
        .Parent = PARENT,              \
    },

static void network_initialize_state_machine_globals(){
    static state_t loc_network_states[] =
        {
            ALL_NM_STATE};

    static state_t loc_Wifi_Active_State[] = {
        ALL_WIFI_STATE(&network_states[NETWORK_WIFI_ACTIVE_STATE], 1)
    };
    static state_t loc_Wifi_Configuring_State[]={
        ALL_WIFI_CONFIGURING_STATE(&network_states[NETWORK_WIFI_CONFIGURING_ACTIVE_STATE], 1)
    };
    memcpy(&network_states,&loc_network_states,sizeof(network_states));
    memcpy(&Wifi_Active_State,&loc_Wifi_Active_State,sizeof(Wifi_Active_State));
    memcpy(&Wifi_Configuring_State,&loc_Wifi_Configuring_State,sizeof(Wifi_Configuring_State));
}
#undef ADD_ROOT
#undef ADD_ROOT_LEAF
#undef ADD_LEAF

/* Every root keeps its states in a plain state_t[] indexed by int, so an enumerator
   belonging to one root will happily index another root's array: in bounds, wrong state,
   and silent. No warning flag on this toolchain catches it -- GCC 8.4 with -Wall -Wextra
   -Wconversion says nothing, and -Wenum-conversion only exists from GCC 10. That is how
   the stuck-in-AP-mode lockup was introduced, where Wifi_Configuring_State was indexed
   with WIFI_CONNECTING_STATE.

   These index constants paste the root's name into the identifier, so naming a state
   that does not belong to the root fails to compile with an undeclared-identifier error.
   Always reach a state through NM_STATE / ACTIVE_STATE / CONFIGURING_STATE, never by
   subscripting the arrays directly. */
#define ADD_ROOT(name, ...) NM_ROOT_IDX_##name = name,
#define ADD_ROOT_LEAF(name, ...) NM_ROOT_IDX_##name = name,
enum { ALL_NM_STATE };
#undef ADD_ROOT
#undef ADD_ROOT_LEAF

#define ADD_LEAF(name, ...) NM_ACTIVE_IDX_##name = name,
enum { ALL_WIFI_STATE(, ) };
#undef ADD_LEAF

#define ADD_LEAF(name, ...) NM_CONFIGURING_IDX_##name = name,
enum { ALL_WIFI_CONFIGURING_STATE(, ) };
#undef ADD_LEAF

#define NM_STATE(name)          (&network_states[NM_ROOT_IDX_##name])
#define ACTIVE_STATE(name)      (&Wifi_Active_State[NM_ACTIVE_IDX_##name])
#define CONFIGURING_STATE(name) (&Wifi_Configuring_State[NM_CONFIGURING_IDX_##name])

#define HANDLE_GLOBAL_EVENT(m)                   \
    if (handle_global_event(m) == EVENT_HANDLED) \
        return EVENT_HANDLED;

static void network_connect_active_ssid(state_machine_t* const State_Machine) {
    network_t* const nm = (network_t*)State_Machine;
    if (network_wifi_connect_active_ssid() != ESP_OK) {
        ESP_LOGE(TAG, "Oups.  Something went wrong!");
        nm->wifi_connected = false;
        // returning to AP mode
        nm->STA_duration = nm->sta_polling_min_ms;
        ESP_LOGD(TAG, "No wifi configured. Go to configuration mode");
        network_async_configure();
    }
}

void initialize_network_handlers(state_machine_t* state_machine){
    MEMTRACE_PRINT_DELTA();
    network_initialize_state_machine_globals();
    MEMTRACE_PRINT_DELTA();
    NETWORK_INSTANTIATED_STATE_handler(state_machine);
    MEMTRACE_PRINT_DELTA();
}
static state_machine_result_t handle_global_event(state_machine_t* state_machine) {
    network_t * net_sm= ((network_t *)state_machine);
    switch (net_sm->Machine.Event) {
        case EN_UPDATE_STATUS:
            // handle the event, but don't swicth
            MEMTRACE_PRINT_DELTA_MESSAGE("handle EN_UPDATE_STATUS - start");
            network_status_update_basic_info();
            MEMTRACE_PRINT_DELTA_MESSAGE("handle EN_UPDATE_STATUS - end");
            return EVENT_HANDLED;
            /* code */
            break;
        case EN_REBOOT:
            ESP_LOGD(TAG,"Called for reboot type %d",net_sm->event_parameters->rtype);
            switch (net_sm->event_parameters->rtype) {
                case OTA:
                    ESP_LOGD(TAG, " Calling guided_restart_ota.");
                    guided_restart_ota();
                    break;
                case RECOVERY:
                    ESP_LOGD(TAG, " Calling guided_factory.");
                    guided_factory();
                    break;
                case RESTART:
                    ESP_LOGD(TAG, " Calling simple_restart.");
                    simple_restart();
                    break;

                default:
                    break;
            }
            return EVENT_UN_HANDLED;
            break;
        case EN_REBOOT_URL:
            if (net_sm->event_parameters->strval) {
                start_ota(net_sm->event_parameters->strval, NULL, 0);
                FREE_AND_NULL(net_sm->event_parameters->strval);
            }
            return EVENT_UN_HANDLED;
            break;

        default:
            break;
    }
    return EVENT_UN_HANDLED;
}




/********************************************************************************************* 
 * INSTANTIATED_STATE
 */
static state_machine_result_t NETWORK_INSTANTIATED_STATE_entry_handler(state_machine_t* const State_Machine) {
    network_handler_entry_print(State_Machine,true);
    NETWORK_EXECUTE_CB(State_Machine);
    network_handler_entry_print(State_Machine,false);
    return EVENT_HANDLED;
}
static state_machine_result_t NETWORK_INSTANTIATED_STATE_handler(state_machine_t* const State_Machine) {
    network_handler_print(State_Machine,true);
    state_machine_result_t result = EVENT_UN_HANDLED;
    network_t* const nm = (network_t *)State_Machine;
    State_Machine->State = NM_STATE(NETWORK_INSTANTIATED_STATE);
    State_Machine->Event = EN_START;
    /* The config values are in seconds and fit a uint16_t; the fields they scale into
       are milliseconds and do not. pollmx=600 used to become 600*1000 truncated to
       10176 ms, capping the backoff at ~10 s instead of 10 min. */
    uint16_t cfg_seconds = 0;
    config_get_uint16t_from_str("pollmx",&cfg_seconds,60);
    nm->sta_polling_max_ms = (uint32_t)cfg_seconds * 1000;
    config_get_uint16t_from_str("apdelay",&cfg_seconds,20);
    nm->ap_duration_ms = (uint32_t)cfg_seconds * 1000;
    config_get_uint16t_from_str("pollmin",&cfg_seconds,15);
    nm->sta_polling_min_ms = (uint32_t)cfg_seconds * 1000;
    config_get_uint16t_from_str("dhcp_tmout",&cfg_seconds,30);
    nm->dhcp_timeout = (uint32_t)cfg_seconds * 1000;
    ESP_LOGI(TAG,"Network manager configuration: polling max %u, polling min %u, ap delay %u, dhcp timeout %u",
        nm->sta_polling_max_ms,nm->sta_polling_min_ms,nm->ap_duration_ms,nm->dhcp_timeout);
    HANDLE_GLOBAL_EVENT(State_Machine);
    if (State_Machine->Event == EN_START) {
        result= local_traverse_state(State_Machine, NM_STATE(NETWORK_INITIALIZING_STATE),__FUNCTION__);
    }
    network_handler_print(State_Machine,false);
    return result;
}
static state_machine_result_t NETWORK_INSTANTIATED_STATE_exit_handler(state_machine_t* const State_Machine) {
    network_exit_handler_print(State_Machine,true);
    network_exit_handler_print(State_Machine,false);
    return EVENT_HANDLED;
}

/********************************************************************************************* 
 * INITIALIZING_STATE
 */
static state_machine_result_t NETWORK_INITIALIZING_STATE_entry_handler(state_machine_t* const State_Machine) {
    network_handler_entry_print(State_Machine,true);    
    
    MEMTRACE_PRINT_DELTA_MESSAGE(" Initializing tcp_ip adapter");
    esp_netif_init();
    MEMTRACE_PRINT_DELTA_MESSAGE(" Creating the default event loop");
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    MEMTRACE_PRINT_DELTA_MESSAGE("Initializing network status");
    init_network_status();
    MEMTRACE_PRINT_DELTA_MESSAGE("Loading wifi global configuration");
    network_wifi_global_init();
    MEMTRACE_PRINT_DELTA_MESSAGE(" Registering event handler");
    esp_event_handler_register(IP_EVENT, ESP_EVENT_ANY_ID, &network_ip_event_handler, NULL);
    MEMTRACE_PRINT_DELTA_MESSAGE(" Initializing network done. Starting http server");
    // send a message to start the connections
    http_server_start(); 
    MEMTRACE_PRINT_DELTA_MESSAGE("Executing Callback");
    NETWORK_EXECUTE_CB(State_Machine);
    network_handler_entry_print(State_Machine,false);
    return EVENT_HANDLED;
}

static state_machine_result_t NETWORK_INITIALIZING_STATE_handler(state_machine_t* const State_Machine) {
     
    network_handler_print(State_Machine,true);
    state_machine_result_t result = EVENT_UN_HANDLED;
    HANDLE_GLOBAL_EVENT(State_Machine);
    switch (State_Machine->Event) {
        case EN_START:
            result= local_traverse_state(State_Machine, ACTIVE_STATE(WIFI_INITIALIZING_STATE),__FUNCTION__);
            break;
        default:
            result= EVENT_UN_HANDLED;
    }
    network_handler_print(State_Machine,false);
    return result;
}
static state_machine_result_t NETWORK_INITIALIZING_STATE_exit_handler(state_machine_t* const State_Machine) {
    network_exit_handler_print(State_Machine,true);
    network_exit_handler_print(State_Machine,false);
    return EVENT_HANDLED;
}

/********************************************************************************************* 
 * WIFI_UP_STATE
 */
static state_machine_result_t NETWORK_WIFI_ACTIVE_STATE_entry_handler(state_machine_t* const State_Machine) {
    network_handler_entry_print(State_Machine,true);
    NETWORK_EXECUTE_CB(State_Machine);
    network_handler_entry_print(State_Machine,false);
    return EVENT_HANDLED;
}
static state_machine_result_t NETWORK_WIFI_ACTIVE_STATE_handler(state_machine_t* const State_Machine) {
    HANDLE_GLOBAL_EVENT(State_Machine);
    network_handler_print(State_Machine,true);
    state_machine_result_t result = EVENT_UN_HANDLED;
    switch (State_Machine->Event)
    {
        case EN_GOT_IP:
            network_status_update_ip_info(UPDATE_CONNECTION_OK);
            result= local_traverse_state(State_Machine, ACTIVE_STATE(WIFI_CONNECTED_STATE),__FUNCTION__);
            break;            
        case EN_SCAN:
            if (network_wifi_start_scan() == ESP_OK) {
                result= EVENT_HANDLED;
            }
            break;
        case EN_SCAN_DONE:
            if(wifi_scan_done() == ESP_OK) {
                result= EVENT_HANDLED;
            }
            break;
        case EN_CONNECT_NEW:
            result= local_traverse_state(State_Machine, ACTIVE_STATE(WIFI_CONNECTING_NEW_STATE),__FUNCTION__);
            break;
        case EN_DELETE:
            result= local_traverse_state(State_Machine,ACTIVE_STATE(WIFI_USER_DISCONNECTED_STATE),__FUNCTION__);
            break;
        default:
            break;
    }
    network_handler_print(State_Machine,false);
    return result;
}
static state_machine_result_t NETWORK_WIFI_ACTIVE_STATE_exit_handler(state_machine_t* const State_Machine) {
    network_exit_handler_print(State_Machine,true);
    network_exit_handler_print(State_Machine,false);
    return EVENT_HANDLED;
}

/********************************************************************************************* 
 * WIFI_INITIALIZING_STATE
 */
static state_machine_result_t WIFI_INITIALIZING_STATE_entry_handler(state_machine_t* const State_Machine) {
    network_t* const nm = (network_t *)State_Machine;
    network_handler_entry_print(State_Machine,true);
    if(!nm->wifi_netif){
        nm->wifi_netif = network_wifi_start();
    }
    if (!is_wifi_up()) {
        messaging_post_message(MESSAGING_WARNING, MESSAGING_CLASS_SYSTEM, "Wifi not started. Load Configuration");
        return EVENT_UN_HANDLED;
    }
    if (network_wifi_get_known_count()>0) {
        ESP_LOGI(TAG, "Existing wifi config found. Attempting to connect.");
        network_async_success();
    } else {
        /* no wifi saved: start soft AP! This is what should happen during a first run */
        ESP_LOGW(TAG, "No saved wifi. Starting AP configuration mode.");
        network_async_configure();
    }
    NETWORK_EXECUTE_CB(State_Machine);
    network_handler_entry_print(State_Machine,false);
    return EVENT_HANDLED;
}

static state_machine_result_t WIFI_INITIALIZING_STATE_handler(state_machine_t* const State_Machine) {
    HANDLE_GLOBAL_EVENT(State_Machine);
    network_handler_print(State_Machine,true);
    state_machine_result_t result = EVENT_HANDLED;
    switch (State_Machine->Event) {
        case EN_CONFIGURE:
            result= local_traverse_state(State_Machine, CONFIGURING_STATE(WIFI_CONFIGURING_STATE),__FUNCTION__);
            break;
        case EN_SUCCESS:
            result= local_switch_state(State_Machine, ACTIVE_STATE(WIFI_CONNECTING_STATE),__FUNCTION__);
            break;
        default:
            result= EVENT_UN_HANDLED;
    }
    network_handler_print(State_Machine,false);
    return result;
}
static state_machine_result_t WIFI_INITIALIZING_STATE_exit_handler(state_machine_t* const State_Machine) {
    network_exit_handler_print(State_Machine,true);
    network_exit_handler_print(State_Machine,false);
    return EVENT_HANDLED;
}


/********************************************************************************************* 
 * WIFI_CONFIGURING_ACTIVE_STATE
 */
static state_machine_result_t NETWORK_WIFI_CONFIGURING_ACTIVE_STATE_entry_handler(state_machine_t* const State_Machine) {
    network_handler_entry_print(State_Machine,true);
    network_t* const nm = (network_t *)State_Machine;
    nm->wifi_ap_netif = network_wifi_config_ap();
    dns_server_start(nm->wifi_ap_netif);
    network_wifi_start_scan();
    network_handler_entry_print(State_Machine,false);
    return EVENT_HANDLED;
}
static state_machine_result_t NETWORK_WIFI_CONFIGURING_ACTIVE_STATE_handler(state_machine_t* const State_Machine) {
    HANDLE_GLOBAL_EVENT(State_Machine);
    network_handler_print(State_Machine,true);
    network_t* const nm = (network_t *)State_Machine;
    state_machine_result_t result = EVENT_HANDLED;
    switch (State_Machine->Event) {
        case EN_SCAN:
            if (network_wifi_start_scan() == ESP_OK) {
                result= EVENT_HANDLED;
            }
            break;
        case EN_SCAN_DONE:
            ESP_LOGD(TAG,"Network configuration active, wifi scan completed");
            if(wifi_scan_done() == ESP_OK) {
                result= EVENT_HANDLED;
            }
            break;   
        case EN_CONNECT_NEW:
            result= local_traverse_state(State_Machine, CONFIGURING_STATE(WIFI_CONFIGURING_CONNECT_STATE),__FUNCTION__);
            break;
        case EN_TIMER:
            /* Background STA polling while the configuration AP is up. Handled here on the
               root so the idle WIFI_CONFIGURING_STATE inherits it; the connect/success
               leaves handle EN_TIMER themselves and never reach this. The timer is
               one-shot, so it has to be re-armed here or the fallback fires exactly once
               and the device stays in AP mode until it is power cycled. */
            if (network_wifi_get_known_count() > 0) {
                /* Never re-arm with 0: network_set_timer(0) stops the timer, which would
                   put us straight back in the stuck-in-AP-mode state this case exists to
                   prevent. */
                if (nm->STA_duration < nm->sta_polling_min_ms) {
                    nm->STA_duration = nm->sta_polling_min_ms;
                } else if (nm->STA_duration < nm->sta_polling_max_ms) {
                    nm->STA_duration *= 1.25;
                }
                network_set_timer(nm->STA_duration, "Wifi Polling timeout");
                ESP_LOGI(TAG, "Still in configuration mode. Retrying saved access points, next poll in %u ms.", nm->STA_duration);
                if (network_wifi_connect_active_ssid() != ESP_OK) {
                    ESP_LOGW(TAG, "Background connection attempt could not be started.");
                }
            }
            break;
        case EN_CONNECTED:
            /* Associated during a background retry; the IP has not arrived yet. Arm the
               DHCP timeout the way WIFI_CONFIGURING_CONNECT_STATE does, so a lease that
               never completes is retried in dhcp_timeout rather than waiting out the
               poll interval, which grows towards sta_polling_max_ms. */
            ESP_LOGI(TAG, "Associated with a saved access point. Waiting for IP address.");
            network_set_timer(nm->dhcp_timeout, "DHCP Timeout");
            break;
        case EN_GOT_IP:
            /* A background retry succeeded. Leave configuration mode; the exit handler
               tears down the DNS hijack and returns the radio to STA. */
            ESP_LOGI(TAG, "Reconnected to a saved access point. Leaving configuration mode.");
            network_status_update_ip_info(UPDATE_CONNECTION_OK);
            result = local_traverse_state(State_Machine, ACTIVE_STATE(WIFI_CONNECTED_STATE),__FUNCTION__);
            break;
        case EN_LOST_CONNECTION:
            /* A background retry failed. Stay put and wait for the next poll. */
            ESP_LOGD(TAG, "Background connection attempt failed. Staying in configuration mode.");
            FREE_AND_NULL(nm->event_parameters->disconnected_event);
            break;
        default:
            result =EVENT_UN_HANDLED;
    }
    network_handler_print(State_Machine,false);
    return result;
}
static state_machine_result_t NETWORK_WIFI_CONFIGURING_ACTIVE_STATE_exit_handler(state_machine_t* const State_Machine) {
    network_exit_handler_print(State_Machine, true);
    /* bring down DNS hijack */
    ESP_LOGD(TAG, " Stopping DNS.");
    dns_server_stop();    
    ESP_LOGD(TAG, "Changing wifi mode to STA.");
    network_wifi_set_sta_mode();
    network_exit_handler_print(State_Machine, false);

    return EVENT_HANDLED;
}


/********************************************************************************************* 
 * WIFI_CONFIGURING_STATE
 */
static state_machine_result_t WIFI_CONFIGURING_STATE_entry_handler(state_machine_t* const State_Machine) {
    network_handler_entry_print(State_Machine,true);
    NETWORK_EXECUTE_CB(State_Machine);
    network_handler_entry_print(State_Machine,false);
    return EVENT_HANDLED;
}
static state_machine_result_t WIFI_CONFIGURING_STATE_handler(state_machine_t* const State_Machine) {
    network_handler_print(State_Machine,true);
    HANDLE_GLOBAL_EVENT(State_Machine);
    network_handler_print(State_Machine,false);
    return EVENT_UN_HANDLED;
}
static state_machine_result_t WIFI_CONFIGURING_STATE_exit_handler(state_machine_t* const State_Machine) {
    network_exit_handler_print(State_Machine,true);
    network_exit_handler_print(State_Machine,false);
    return EVENT_HANDLED;
}

/********************************************************************************************* 
 * WIFI_CONFIGURING_CONNECT_STATE
 */
static state_machine_result_t WIFI_CONFIGURING_CONNECT_STATE_entry_handler(state_machine_t* const State_Machine) {
    network_t* const nm = (network_t *)State_Machine;
    network_handler_entry_print(State_Machine,true);
    network_start_stop_dhcp_client(nm->wifi_netif, true);
    network_wifi_connect(nm->event_parameters->ssid,nm->event_parameters->password);
    FREE_AND_NULL(nm->event_parameters->ssid);
    FREE_AND_NULL(nm->event_parameters->password);
    NETWORK_EXECUTE_CB(State_Machine);
    network_handler_entry_print(State_Machine,false);
    return EVENT_HANDLED;
}
static state_machine_result_t WIFI_CONFIGURING_CONNECT_STATE_handler(state_machine_t* const State_Machine) {
    HANDLE_GLOBAL_EVENT(State_Machine);
    network_handler_print(State_Machine,true);
    network_t* const nm = (network_t *)State_Machine;
    state_machine_result_t result = EVENT_HANDLED;
    switch (State_Machine->Event) {
        case EN_CONNECTED:
            result=EVENT_HANDLED;
            ESP_LOGI(TAG,"Wifi was connected. Waiting for IP address");
            network_set_timer(nm->dhcp_timeout,"DHCP Timeout");
            break;
        case EN_GOT_IP:
            network_status_update_ip_info(UPDATE_CONNECTION_OK); 
            result= local_traverse_state(State_Machine, CONFIGURING_STATE(WIFI_CONFIGURING_CONNECT_SUCCESS_STATE),__FUNCTION__);
            break;
        case EN_LOST_CONNECTION:
            if(nm->event_parameters->disconnected_event->reason == WIFI_REASON_ASSOC_LEAVE) {
                ESP_LOGI(TAG,"Wifi was disconnected from previous access point. Waiting to connect.");
            }
            else {
                network_status_update_ip_info(UPDATE_FAILED_ATTEMPT);
                result = local_traverse_state(State_Machine, CONFIGURING_STATE(WIFI_CONFIGURING_STATE),__FUNCTION__);
            }
            break;
        case EN_TIMER:
            ESP_LOGW(TAG,"Connection timeout.  (%s)",STR_OR_ALT(nm->timer_tag, "Unknown"));
            network_status_update_ip_info(UPDATE_FAILED_ATTEMPT);
            result = local_traverse_state(State_Machine, CONFIGURING_STATE(WIFI_CONFIGURING_STATE),__FUNCTION__);
            break;
        default:
            result= EVENT_UN_HANDLED;
    }
    network_handler_print(State_Machine,false);
    return result;
}
static state_machine_result_t WIFI_CONFIGURING_CONNECT_STATE_exit_handler(state_machine_t* const State_Machine) {
    network_exit_handler_print(State_Machine,true);

    FREE_AND_NULL(((network_t *)State_Machine)->event_parameters->disconnected_event);
    network_set_timer(0,NULL);
    network_exit_handler_print(State_Machine,false);
    return EVENT_HANDLED;
}

/********************************************************************************************* 
 * WIFI_CONFIGURING_CONNECT_SUCCESS_STATE
 */
static state_machine_result_t WIFI_CONFIGURING_CONNECT_SUCCESS_STATE_entry_handler(state_machine_t* const State_Machine) {
    network_handler_entry_print(State_Machine,true);
    network_status_update_ip_info(UPDATE_CONNECTION_OK);
    ESP_LOGD(TAG, "Saving wifi configuration.");
    network_wifi_save_sta_config();
    NETWORK_EXECUTE_CB(State_Machine);
    network_handler_entry_print(State_Machine,false);
    return EVENT_HANDLED;
}
static state_machine_result_t WIFI_CONFIGURING_CONNECT_SUCCESS_STATE_handler(state_machine_t* const State_Machine) {
    network_handler_print(State_Machine,true);
    state_machine_result_t result = EVENT_HANDLED;
    network_t* const nm = (network_t *)State_Machine;
    switch (State_Machine->Event) {
         case EN_UPDATE_STATUS:
            network_status_update_basic_info();
            network_set_timer(nm->ap_duration_ms,"Access point teardown"); // set a timer to tear down the AP mode
            break;
        case EN_TIMER:
            network_status_update_basic_info();
            result= local_traverse_state(State_Machine, ACTIVE_STATE(WIFI_CONNECTED_STATE),__FUNCTION__);
            break;
        default:
            result= EVENT_UN_HANDLED;
    }
    // Process global handler at the end, since we want to overwrite
    // UPDATE_STATUS with our own logic above
    HANDLE_GLOBAL_EVENT(State_Machine);
    network_handler_print(State_Machine,false);
    return result;
}
static state_machine_result_t WIFI_CONFIGURING_CONNECT_SUCCESS_STATE_exit_handler(state_machine_t* const State_Machine) {
    network_exit_handler_print(State_Machine,true);
    network_set_timer(0,NULL);
    network_exit_handler_print(State_Machine,false);
    return EVENT_HANDLED;
}




/********************************************************************************************* 
 * WIFI_CONNECTING_STATE
 */
static state_machine_result_t WIFI_CONNECTING_STATE_entry_handler(state_machine_t* const State_Machine) {
    network_t* const nm = (network_t *)State_Machine;
    network_handler_entry_print(State_Machine,true);
    network_start_stop_dhcp_client(nm->wifi_netif, true);
    network_connect_active_ssid(State_Machine);
    nm->STA_duration = nm->sta_polling_min_ms;
    /* create timer for background STA connection */
    network_set_timer(nm->STA_duration,"Wifi Polling timeout");    
    NETWORK_EXECUTE_CB(State_Machine);
    network_handler_entry_print(State_Machine,false);
    return EVENT_HANDLED;
}
static state_machine_result_t WIFI_CONNECTING_STATE_handler(state_machine_t* const State_Machine) {
    HANDLE_GLOBAL_EVENT(State_Machine);
    state_machine_result_t result = EVENT_HANDLED;
    network_t* const nm = (network_t *)State_Machine;
    network_handler_print(State_Machine,true);
    switch (State_Machine->Event) {
        case EN_CONNECTED:
            // nothing to do here. Let's wait for IP address 
            break;
        case EN_TIMER:
            // try connecting again.
            // todo: implement multi-ap logic
            ESP_LOGI(TAG, "Timer: %s ",STR_OR_ALT(nm->timer_tag,"Ethernet link not detected"));
            network_connect_active_ssid(State_Machine);
            break;
        case EN_LOST_CONNECTION:
            if(nm->event_parameters->disconnected_event->reason == WIFI_REASON_ASSOC_LEAVE || nm->event_parameters->disconnected_event->reason == WIFI_REASON_AUTH_EXPIRE || nm->event_parameters->disconnected_event->reason ==  WIFI_REASON_ASSOC_EXPIRE) {
                ESP_LOGI(TAG,"Wifi was disconnected from previous access point. Waiting to connect.");
            }
            else if(nm->event_parameters->disconnected_event->reason != WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT) {
                /* Hand back to the retry/backoff engine instead of dropping straight into
                   AP configuration mode. BEACON_TIMEOUT (200) and NO_AP_FOUND (201) only
                   mean the access point is not back yet, and are the normal reasons seen
                   after an outage. WIFI_LOST_CONNECTION_STATE owns the retry budget and
                   falls back to AP mode itself once that budget is spent. */
                ESP_LOGW(TAG,"Connection attempt failed (reason %d). Handing back to the retry logic.",
                    nm->event_parameters->disconnected_event->reason);
                network_status_update_ip_info(UPDATE_FAILED_ATTEMPT);
                result = local_traverse_state(State_Machine, ACTIVE_STATE(WIFI_LOST_CONNECTION_STATE),__FUNCTION__);
            }
            break;
        default:
            result = EVENT_UN_HANDLED;
    }
    network_handler_print(State_Machine,false);
    return result;
}
static state_machine_result_t WIFI_CONNECTING_STATE_exit_handler(state_machine_t* const State_Machine) {
    network_exit_handler_print(State_Machine,true);
    network_exit_handler_print(State_Machine,false);
    return EVENT_HANDLED;
}

/********************************************************************************************* 
 * WIFI_CONNECTING_NEW_STATE
 */
static state_machine_result_t WIFI_CONNECTING_NEW_STATE_entry_handler(state_machine_t* const State_Machine) {
    network_t* const nm = (network_t *)State_Machine;
    network_handler_entry_print(State_Machine,true);
    network_start_stop_dhcp_client(nm->wifi_netif, true);
    network_wifi_connect(nm->event_parameters->ssid,nm->event_parameters->password);
    FREE_AND_NULL(nm->event_parameters->ssid);
    FREE_AND_NULL(nm->event_parameters->password);
    NETWORK_EXECUTE_CB(State_Machine);
    network_handler_entry_print(State_Machine,false);
    return EVENT_HANDLED;
}
static state_machine_result_t WIFI_CONNECTING_NEW_STATE_handler(state_machine_t* const State_Machine) {
    HANDLE_GLOBAL_EVENT(State_Machine);
    network_handler_print(State_Machine,true);
    state_machine_result_t result = EVENT_HANDLED;
    switch (State_Machine->Event) {
        case EN_GOT_IP:
            network_status_update_ip_info(UPDATE_CONNECTION_OK); 
            result= local_traverse_state(State_Machine, ACTIVE_STATE(WIFI_CONNECTED_STATE),__FUNCTION__);
            break;
        case EN_CONNECTED:
            ESP_LOGD(TAG,"Successfully connected to the new access point. Waiting for IP Address");
            result = EVENT_HANDLED;
            break;
        case EN_LOST_CONNECTION:
            if(((network_t *)State_Machine)->event_parameters->disconnected_event->reason == WIFI_REASON_ASSOC_LEAVE){
                ESP_LOGD(TAG,"Successfully disconnected from the existing access point. ");
                return EVENT_HANDLED;
            }
            ESP_LOGW(TAG,"Trying to connect failed");
            result = local_traverse_state(State_Machine, ACTIVE_STATE(WIFI_CONNECTING_NEW_FAILED_STATE),__FUNCTION__);
            break;

        default:
            result= EVENT_UN_HANDLED;
    }
    network_handler_print(State_Machine,false);
    return result;
}
static state_machine_result_t WIFI_CONNECTING_NEW_STATE_exit_handler(state_machine_t* const State_Machine) {
    network_exit_handler_print(State_Machine,true);
    network_set_timer(0,NULL);
    FREE_AND_NULL(((network_t *)State_Machine)->event_parameters->disconnected_event);
    network_exit_handler_print(State_Machine,false);
    
    return EVENT_HANDLED;
}



/********************************************************************************************* 
 * WIFI_CONNECTING_NEW_FAILED_STATE
 */
static state_machine_result_t WIFI_CONNECTING_NEW_FAILED_STATE_entry_handler(state_machine_t* const State_Machine) {
    network_t* const nm = (network_t *)State_Machine;
    network_handler_entry_print(State_Machine,true);
    if (nm->wifi_connected ) {
        // Wifi was already connected to an existing access point. Restore connection
        network_connect_active_ssid(State_Machine);      
    } 
  
    NETWORK_EXECUTE_CB(State_Machine);
    network_handler_entry_print(State_Machine,false);
    return EVENT_HANDLED;
}
static state_machine_result_t WIFI_CONNECTING_NEW_FAILED_STATE_handler(state_machine_t* const State_Machine) {
    HANDLE_GLOBAL_EVENT(State_Machine);
    network_handler_print(State_Machine,true);
    state_machine_result_t result = EVENT_HANDLED;
    switch (State_Machine->Event) {
        case EN_GOT_IP:
            network_status_update_ip_info(UPDATE_FAILED_ATTEMPT_AND_RESTORE); 
            result= local_traverse_state(State_Machine, ACTIVE_STATE(WIFI_CONNECTED_STATE),__FUNCTION__);
            break;
        case EN_CONNECTED:
            ESP_LOGD(TAG,"Successfully connected to the previous access point. Waiting for IP Address");
            result = EVENT_HANDLED;
            break;
        case EN_LOST_CONNECTION:
            network_status_update_ip_info(UPDATE_FAILED_ATTEMPT);
            messaging_post_message(MESSAGING_ERROR, MESSAGING_CLASS_SYSTEM, "Unable to fall back to previous access point.");
            result = EVENT_HANDLED;
            break;

        default:
            result= EVENT_UN_HANDLED;
    }
    network_handler_print(State_Machine,false);
    return result;
}
static state_machine_result_t WIFI_CONNECTING_NEW_FAILED_STATE_exit_handler(state_machine_t* const State_Machine) {
    network_exit_handler_print(State_Machine,true);
    network_set_timer(0,NULL);
    FREE_AND_NULL(((network_t *)State_Machine)->event_parameters->disconnected_event);
    network_exit_handler_print(State_Machine,false);
    
    return EVENT_HANDLED;
}



/********************************************************************************************* 
 * WIFI_CONNECTED_STATE
 */
static state_machine_result_t WIFI_CONNECTED_STATE_entry_handler(state_machine_t* const State_Machine) {
    network_t* const nm = (network_t *)State_Machine;
    network_handler_entry_print(State_Machine,true);
    nm->last_connected = esp_timer_get_time();
    /* Clear the retry budget on success. It used to be reset only when it ran out, so
       after WIFI_MANAGER_MAX_RETRY outages in the lifetime of a boot every later drop
       skipped the retry path and went straight to AP configuration mode. */
    nm->retries = 0;
    // cancel timeout pulse
    network_set_timer(0,NULL);
    ESP_LOGD(TAG, "Checking if wifi config changed.");
    if (network_wifi_sta_config_changed()) {
        ESP_LOGD(TAG, "Wifi Config changed. Saving it.");
        network_wifi_save_sta_config();
    }
    ESP_LOGD(TAG, "Updating the ip info json.");
    nm->wifi_connected = true;
    NETWORK_EXECUTE_CB(State_Machine);
    network_handler_entry_print(State_Machine,false);
    return EVENT_HANDLED;
}
static state_machine_result_t WIFI_CONNECTED_STATE_handler(state_machine_t* const State_Machine) {
    HANDLE_GLOBAL_EVENT(State_Machine);
    network_handler_print(State_Machine,true);
    state_machine_result_t result = EVENT_HANDLED;
    switch (State_Machine->Event) {
        case EN_LOST_CONNECTION:
            result= local_traverse_state(State_Machine, ACTIVE_STATE(WIFI_LOST_CONNECTION_STATE),__FUNCTION__);
            break;
        default:
            result = EVENT_UN_HANDLED;
            break;
    }
    network_handler_print(State_Machine,false);
    return result;
}
static state_machine_result_t WIFI_CONNECTED_STATE_exit_handler(state_machine_t* const State_Machine) {
    network_exit_handler_print(State_Machine,true);
    FREE_AND_NULL(((network_t *)State_Machine)->event_parameters->disconnected_event);
    network_exit_handler_print(State_Machine,false);
    return EVENT_HANDLED;
}


/********************************************************************************************* 
 * WIFI_USER_DISCONNECTED_STATE
 */
static state_machine_result_t WIFI_USER_DISCONNECTED_STATE_entry_handler(state_machine_t* const State_Machine) {
    network_handler_entry_print(State_Machine,true);
    ESP_LOGD(TAG, " WiFi disconnected by user");
    network_wifi_clear_config();
    network_status_update_ip_info(UPDATE_USER_DISCONNECT);
    NETWORK_EXECUTE_CB(State_Machine);
    network_handler_entry_print(State_Machine,false);
    return EVENT_HANDLED;
}
static state_machine_result_t WIFI_USER_DISCONNECTED_STATE_handler(state_machine_t* const State_Machine) {
    HANDLE_GLOBAL_EVENT(State_Machine);
    network_handler_print(State_Machine,true);
    state_machine_result_t result = EVENT_HANDLED;
    switch (State_Machine->Event) {
        case EN_LOST_CONNECTION:
            // this is a success! we're actually asking to disconnect
            result= local_traverse_state(State_Machine, CONFIGURING_STATE(WIFI_CONFIGURING_STATE),__FUNCTION__);
        break;
        default:
            result= EVENT_UN_HANDLED;
    }
    network_handler_print(State_Machine,false);
    return result;
}
static state_machine_result_t WIFI_USER_DISCONNECTED_STATE_exit_handler(state_machine_t* const State_Machine) {
    network_exit_handler_print(State_Machine,true);
    network_exit_handler_print(State_Machine,false);
    return EVENT_HANDLED;
}

/********************************************************************************************* 
 * WIFI_LOST_CONNECTION_STATE
 */
static state_machine_result_t WIFI_LOST_CONNECTION_STATE_entry_handler(state_machine_t* const State_Machine) {
    network_t* const nm = (network_t *)State_Machine;
    network_handler_entry_print(State_Machine,true);
    ESP_LOGE(TAG, " WiFi Connection lost.");
    messaging_post_message(MESSAGING_WARNING, MESSAGING_CLASS_SYSTEM, "WiFi Connection lost");
    network_status_update_ip_info(UPDATE_LOST_CONNECTION);
    network_status_safe_reset_sta_ip_string();
    if (nm->last_connected > 0)
        nm->total_connected_time += ((esp_timer_get_time() - nm->last_connected) / (1000 * 1000));
    nm->last_connected = 0;
    nm->num_disconnect++;
    ESP_LOGW(TAG, " Wifi disconnected. Number of disconnects: %d, Average time connected: %d", nm->num_disconnect, nm->num_disconnect > 0 ? (nm->total_connected_time / nm->num_disconnect) : 0);
    if (nm->retries < WIFI_MANAGER_MAX_RETRY) {
        nm->retries++;
        ESP_LOGD(TAG, " Retrying connection connection, %d/%d.", nm->retries, WIFI_MANAGER_MAX_RETRY);
        network_async(EN_CONNECT);
    } else {
        /* In this scenario the connection was lost beyond repair */
        nm->retries = 0;
        network_status_update_ip_info(UPDATE_LOST_CONNECTION);
        wifi_mode_t mode;
        ESP_LOGW(TAG, " All connect retry attempts failed.");

        /* put us in softAP mode first */
        esp_wifi_get_mode(&mode);
        if (WIFI_MODE_APSTA != mode) {
            nm->STA_duration = nm->sta_polling_min_ms;
            network_async_configure();
        } else if (nm->STA_duration < nm->sta_polling_max_ms) {
            nm->STA_duration *= 1.25;
        }

        /* keep polling for existing connection */
        network_set_timer(nm->STA_duration, "Wifi Polling timeout");
        ESP_LOGD(TAG, " STA search slow polling of %d", nm->STA_duration);
    }

    NETWORK_EXECUTE_CB(State_Machine);
    network_handler_entry_print(State_Machine,false);
    return EVENT_HANDLED;
}
static state_machine_result_t WIFI_LOST_CONNECTION_STATE_handler(state_machine_t* const State_Machine) {
    HANDLE_GLOBAL_EVENT(State_Machine);
    network_t* const nm = (network_t *)State_Machine;
    state_machine_result_t result = EVENT_HANDLED;
    network_handler_print(State_Machine,true);
    switch (State_Machine->Event) {
        case EN_CONFIGURE:
            result= local_traverse_state(State_Machine, CONFIGURING_STATE(WIFI_CONFIGURING_STATE),__FUNCTION__);
            break;
        case EN_TIMER:
            ESP_LOGI(TAG, "Timer: %s ",STR_OR_ALT(nm->timer_tag,"Lost connection"));
            result= local_traverse_state(State_Machine, ACTIVE_STATE(WIFI_LOST_CONNECTION_STATE),__FUNCTION__);
            break;
        case EN_CONNECT:
            result= local_traverse_state(State_Machine, ACTIVE_STATE(WIFI_CONNECTING_STATE),__FUNCTION__);
            break;
        default:
            result= EVENT_UN_HANDLED;
    }
    network_handler_print(State_Machine,false);
    return result;
}
static state_machine_result_t WIFI_LOST_CONNECTION_STATE_exit_handler(state_machine_t* const State_Machine) {
    network_exit_handler_print(State_Machine,true);
    FREE_AND_NULL(((network_t *)State_Machine)->event_parameters->disconnected_event);
    network_exit_handler_print(State_Machine,false);
    return EVENT_HANDLED;
}

static state_machine_result_t local_switch_state(state_machine_t* state_machine,
                                                 const state_t* const target_state, const char * caller) {
    const state_t* source = state_machine->State;
    NETWORK_PRINT_TRANSITION(true, "BEGIN SWITCH", ((network_t *)state_machine)->source_state, target_state, state_machine->Event, true,caller);
    state_machine_result_t result = switch_state(state_machine, target_state);
    NETWORK_PRINT_TRANSITION( false,"BEGIN SWITCH", ((network_t *)state_machine)->source_state, target_state, state_machine->Event, true,caller);
    ((network_t *)state_machine)->source_state = source;
    return result;
}
static state_machine_result_t local_traverse_state(state_machine_t* const state_machine,
                                                   const state_t* const target_state, const char * caller) {
    const state_t *  source = state_machine->State;
    NETWORK_PRINT_TRANSITION( true,"BEGIN TRAVERSE", ((network_t *)state_machine)->source_state, target_state, state_machine->Event, true, caller);
    state_machine_result_t result = traverse_state(state_machine, target_state);
    NETWORK_PRINT_TRANSITION( false,"END TRAVERSE", ((network_t *)state_machine)->source_state, target_state, state_machine->Event, true,caller);
    ((network_t *)state_machine)->source_state = source;
    return result;
}
