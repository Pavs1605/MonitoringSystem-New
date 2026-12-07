// Monitoring Dashboard: connects to Central's WebSocket feed (C-D8, C-D34) and shows READING and ALARM
// messages (C-D7) per sensor type. Plain JS, no build step (UI-D1).
(function () {
    "use strict";

    const config = window.DASHBOARD_CONFIG || {};
    const WS_URL = config.wsUrl || "ws://localhost:9000/ws/readings";
    // UI-D5: rows kept per table
    const MAX_ENTRIES = Number(config.maxEntries) > 0 ? Number(config.maxEntries) : 200;

    // UI-D7: same reconnect policy as the MonitoringClient (C-D10): 3 s, 6 s, 12 s, then stop.
    // Hard-coded on purpose, like the client. A successful connection resets the count.
    const RETRY_BASE_MS = 3000;
    const MAX_RETRIES = 3;

    const SENSOR_TYPES = ["TEMPERATURE", "HUMIDITY"];

    let retries = 0;

    // ---------- Tabs ----------

    function initTabs() {
        document.querySelectorAll(".main-tabs .tab").forEach(tab => {
            tab.addEventListener("click", () => {
                const type = tab.dataset.type;
                document.querySelectorAll(".main-tabs .tab")
                    .forEach(t => t.classList.toggle("active", t === tab));
                document.querySelectorAll(".type-panel")
                    .forEach(p => p.classList.toggle("active", p.dataset.type === type));
            });
        });
        document.querySelectorAll(".type-panel").forEach(panel => {
            panel.querySelectorAll(".sub-tabs .tab").forEach(tab => {
                tab.addEventListener("click", () => {
                    const view = tab.dataset.view;
                    panel.querySelectorAll(".sub-tabs .tab")
                        .forEach(t => t.classList.toggle("active", t === tab));
                    panel.querySelectorAll(".view")
                        .forEach(v => v.classList.toggle("active", v.dataset.view === view));
                });
            });
        });
    }

    // ---------- Connection ----------

    function setStatus(cssClass, text) {
        const el = document.getElementById("connection-status");
        el.className = "status " + cssClass;
        el.textContent = text;
    }

    function connect() {
        setStatus("status-connecting", "Connecting to " + WS_URL + " ...");
        let socket;
        try {
            socket = new WebSocket(WS_URL);
        } catch (e) {
            // An invalid URL throws here; retrying cannot fix it
            console.error("Invalid WebSocket URL " + WS_URL, e);
            setStatus("status-disconnected", "Invalid WebSocket URL: " + WS_URL);
            return;
        }

        socket.onopen = () => {
            retries = 0;
            console.info("Connected to " + WS_URL);
            setStatus("status-connected", "Connected to " + WS_URL);
        };
        socket.onmessage = event => handleMessage(event.data);
        // onerror is always followed by onclose, so the retry is decided in onclose only
        socket.onclose = () => scheduleReconnect();
    }

    function scheduleReconnect() {
        if (retries >= MAX_RETRIES) {
            console.error("Could not connect to " + WS_URL + " after " + MAX_RETRIES + " retries. Stopped.");
            setStatus("status-disconnected", "Disconnected from " + WS_URL + ". Refresh the page to try again.");
            return;
        }
        const delay = RETRY_BASE_MS * Math.pow(2, retries);
        retries++;
        console.warn("Connection to " + WS_URL + " lost or failed. Retry " + retries + " of " + MAX_RETRIES
            + " in " + delay / 1000 + " s");
        setStatus("status-connecting", "Disconnected. Retry " + retries + " of " + MAX_RETRIES
            + " in " + delay / 1000 + " s ...");
        setTimeout(connect, delay);
    }

    // ---------- Messages ----------

    function handleMessage(data) {
        let msg;
        try {
            msg = JSON.parse(data);
        } catch (e) {
            console.warn("Ignored message that is not JSON: " + data);
            return;
        }
        if (!SENSOR_TYPES.includes(msg.sensorType)) {
            console.warn("Ignored message with unknown sensorType: " + data);
            return;
        }
        if (msg.messageType === "READING") {
            addRow(msg.sensorType + "-readings", [
                formatTime(msg.receivedAt), msg.warehouseId, msg.sensorId, msg.value + " " + msg.unit
            ], false);
        } else if (msg.messageType === "ALARM") {
            addRow(msg.sensorType + "-alarms", [
                formatTime(msg.receivedAt), msg.warehouseId, msg.sensorId, msg.value + " " + msg.unit,
                msg.threshold + " " + msg.thresholdUnit
            ], true);
            showAlarmPopup(msg);
        } else {
            console.warn("Ignored message with unknown messageType: " + data);
        }
    }

    // Newest row on top; the oldest row is dropped once the table holds MAX_ENTRIES rows (UI-D5)
    function addRow(tbodyId, cells, isAlarm) {
        const tbody = document.getElementById(tbodyId);
        const empty = tbody.querySelector("tr.empty");
        if (empty) {
            empty.remove();
        }
        const row = document.createElement("tr");
        if (isAlarm) {
            row.className = "alarm-row";
        }
        cells.forEach(text => {
            const td = document.createElement("td");
            td.textContent = text; // textContent, never innerHTML: feed values are not trusted as HTML
            row.appendChild(td);
        });
        tbody.insertBefore(row, tbody.firstChild);
        while (tbody.rows.length > MAX_ENTRIES) {
            tbody.deleteRow(tbody.rows.length - 1);
        }
    }

    // UI-D6: one popup per alarm, stacked in the top-right corner, newest on top, closed only by the user
    function showAlarmPopup(msg) {
        const popup = document.createElement("div");
        popup.className = "alarm-popup";
        popup.setAttribute("role", "alert");

        const close = document.createElement("button");
        close.className = "alarm-close";
        close.setAttribute("aria-label", "Close alarm");
        close.textContent = "×";
        close.addEventListener("click", () => popup.remove());

        const title = document.createElement("div");
        title.className = "alarm-title";
        title.textContent = "ALARM: " + label(msg.sensorType) + " " + msg.warehouseId + " / " + msg.sensorId;

        const body = document.createElement("div");
        body.className = "alarm-body";
        body.textContent = "Value " + msg.value + " " + msg.unit + " has crossed threshold "
            + msg.threshold + " " + msg.thresholdUnit;

        const time = document.createElement("div");
        time.className = "alarm-time";
        time.textContent = formatTime(msg.receivedAt);

        popup.append(close, title, body, time);
        const container = document.getElementById("alarm-popups");
        container.insertBefore(popup, container.firstChild);
    }

    function label(sensorType) {
        return sensorType === "TEMPERATURE" ? "Temperature" : "Humidity";
    }

    // receivedAt is an ISO-8601 instant; shown in the browser's local time zone
    function formatTime(iso) {
        const date = new Date(iso);
        return isNaN(date.getTime()) ? String(iso) : date.toLocaleString();
    }

    initTabs();
    connect();
})();
