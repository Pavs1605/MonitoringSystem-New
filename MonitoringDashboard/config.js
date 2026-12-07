// UI-D4: dashboard settings, read at runtime (no rebuild needed).
// Docker Compose replaces this file on start from config.js.template (env DASHBOARD_WS_URL, DASHBOARD_MAX_ENTRIES).
window.DASHBOARD_CONFIG = {
    // Central's WebSocket feed. The browser connects to it, so use an address reachable from the browser.
    wsUrl: "ws://localhost:9000/ws/readings",
    // UI-D5: rows kept in each table (Temperature/Humidity x Readings/Alarms); the oldest row is removed first
    maxEntries: 200
};
