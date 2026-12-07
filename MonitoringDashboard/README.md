# MonitoringDashboard

Browser dashboard for the Central Monitoring Service feed. Plain HTML, CSS and JavaScript with no build step (UI-D1).
It connects to Central's WebSocket (`ws://localhost:9000/ws/readings` by default) and shows the READING and ALARM
messages (C-D7). Decisions UI-D1 to UI-D8 are in [SYSTEM-ARCHITECTURE.md](../SYSTEM-ARCHITECTURE.md#46-monitoringdashboard).

- **Tabs:** Temperature and Humidity, each with a Readings and an Alarms sub-tab. Each table shows the newest row on top
  and keeps the last 200 rows; the oldest is removed first (UI-D5).
- **Alarm popups:** every ALARM opens a popup in the top-right corner. Popups stack (newest on top) and stay until
  closed with the × button (UI-D6). With many alarms the stack scrolls.
- **Connection status:** shown next to the title. If Central is down or the connection drops, it retries after 3 s, 6 s
  and 12 s, then stops and shows "Disconnected"; refresh the page to try again. A successful connect resets the count.
  Same policy as the MonitoringClient, hard-coded (UI-D7).
- The feed is live only: a page refresh starts with empty tables (C-D4).

## Files

| File | Purpose |
|---|---|
| `index.html` | Page layout: tabs, tables, popup container |
| `app.js` | WebSocket connection, reconnect, message handling, tables and popups |
| `styles.css` | Styles |
| `config.js` | Settings: `wsUrl`, `maxEntries` (UI-D4) |
| `config.js.template` | Used by Docker only: regenerates `config.js` from env variables on container start |
| `Dockerfile` | `nginx:1.27-alpine` serving the static files on port 80 |

## Run

**Docker Compose (from the repo root):** `docker compose up -d --build` also starts the dashboard. Open
<http://localhost:3000>.

**Without Docker:** open `index.html` directly in a browser (double-click), with Central running on port 9000.

## Settings (UI-D4)

| Setting | `config.js` | Docker env variable | Default |
|---|---|---|---|
| Central WebSocket URL | `wsUrl` | `DASHBOARD_WS_URL` | `ws://localhost:9000/ws/readings` |
| Rows kept per table | `maxEntries` | `DASHBOARD_MAX_ENTRIES` | `200` |

The browser (not the container) opens the WebSocket, so the URL must be reachable from the browser. That is why
Docker Compose uses `localhost:9000` and not the container name `central-monitoring-service`.

Central needs no change for the dashboard: browsers do not apply CORS to WebSockets, and Central's WebFlux handler does
not check the `Origin` header.
