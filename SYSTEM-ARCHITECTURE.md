# Monitoring System – System Architecture

This document describes the whole system on one page: a diagram, what each component does, and the key decisions for each one.
The full decision logs are kept in each project's own document:

| Part | Detailed decision log |
|---|---|
| Sensor simulators (TemperatureSensor, HumiditySensor) | [architecture.md](architecture.md) (D1–D38) |
| WarehouseService | [WarehouseService/architecture.md](WarehouseService/architecture.md) (D1–D42) |
| CentralMonitoringService and MonitoringClient | [CentralMonitoringService/architecture.md](CentralMonitoringService/architecture.md) (D1–D39) |

> **Core vs test tools.** The solution is the **WarehouseService** and the **CentralMonitoringService**. The sensor simulators (TemperatureSensor, HumiditySensor) only simulate devices and generate load for testing, and the MonitoringClient only stands in for a frontend. The MonitoringDashboard (section 4.6) is a browser view of the same feed. None of these three is part of the core; the core services work with any UDP sender (for example netcat) and any WebSocket client.

D-numbers below refer to those documents. Each document numbers its decisions separately: **S-D** = sensors, **W-D** = warehouse, **C-D** = central. The dashboard's decisions are listed in section 4.6 of this document: **UI-D**.

---

## 1. Goal (from the brief)

- Warehouse sensors send measurements over UDP: temperature to port **3344**, humidity to port **3355**, with the payload `sensor_id=t1; value=30`.
- A **Central Monitoring Service** watches several warehouses and holds the thresholds: **35 °C** for temperature and **50 %** for humidity.
- When a reading **crosses its threshold**, an **alarm** must appear in the logs or console.
- The system is **reactive** and written in Java. A message broker is optional, and we use Kafka.

## 2. Architecture diagram

```mermaid
flowchart LR
    subgraph Sensors["Sensor simulators (plain Java, Reactor Netty)"]
        T["TemperatureSensor<br/>t1 (2 min), t2 (3 min)"]
        H["HumiditySensor<br/>h1 (4 min), h2 (5 min)"]
    end

    subgraph WH["WarehouseService w1 (Spring Boot, port 8080)"]
        U1["UDP listener :3344"]
        U2["UDP listener :3355"]
        PH["Packet handler<br/>parse + validate<br/>(type + unit from port)"]
        RS["ReadingService<br/>@Transactional<br/>reading + outbox row"]
        OP["Outbox poller<br/>every 1 s, batch 200,<br/>retry with backoff 1 s..60 s"]
    end

    DB[("PostgreSQL<br/>schema warehouse<br/>sensor, readings, outbox")]

    subgraph K["Kafka"]
        KT["readings_sensor_temperature_topic"]
        KH["readings_sensor_humidity_topic"]
        KD["*_dlq topics"]
    end

    subgraph C["CentralMonitoringService (Spring Boot, port 9000)"]
        KL["@KafkaListener<br/>virtual threads, AckMode.RECORD"]
        RP["ReadingProcessor<br/>validate, unit conversion,<br/>threshold check"]
        LOG["Console log<br/>INFO reading / WARN alarm"]
        SINK["Reactor sink -><br/>WebFlux WebSocket /ws/readings"]
    end

    MC["MonitoringClient<br/>(plain Java, Reactor Netty WS client)"]
    MD["MonitoringDashboard<br/>(browser, plain HTML/JS,<br/>nginx :3000)"]

    T -- "UDP sensor_id=t1; value=31" --> U1
    H -- "UDP sensor_id=h1; value=40" --> U2
    U1 --> PH
    U2 --> PH
    PH --> RS
    RS --> DB
    DB --> OP
    OP -- "key w1:t1, JSON" --> KT
    OP --> KH
    OP -. "non-retryable only" .-> KD
    KT --> KL
    KH --> KL
    KL --> RP
    RP --> LOG
    RP --> SINK
    SINK -- "READING / ALARM JSON" --> MC
    SINK -- "READING / ALARM JSON" --> MD
```

The same diagram as plain text, for viewers that do not render Mermaid:

```
 TemperatureSensor (t1, t2) ──UDP :3344──┐
 HumiditySensor    (h1, h2) ──UDP :3355──┤
                                         v
 ┌──────────────── WarehouseService (w1) ────────────────┐
 │ UDP listeners ─> handler (parse, validate via cache)   │
 │   ─> @Transactional: INSERT reading + INSERT outbox ──────> PostgreSQL (schema warehouse)
 │ Outbox poller (1 s) <──────────────────────────────────────┘
 └───────────────┬────────────────────────────────────────┘
                 │ Kafka, key "w1:t1", JSON (retry 1 s..60 s until Kafka is back; *_dlq for bad messages)
                 v
   readings_sensor_temperature_topic / readings_sensor_humidity_topic
                 │
                 v
 ┌──────────── CentralMonitoringService ─────────────────┐
 │ @KafkaListener (virtual threads, commit per record)    │
 │   ─> ReadingProcessor: validate, convert unit,         │
 │      compare with threshold (warehouse + sensor)       │
 │   ─> log READING (INFO) / ALARM (WARN)  <- brief output│
 │   ─> Reactor sink ─> WebFlux WebSocket :9000/ws/readings│
 └───────────────┬────────────────────────────────────────┘
                 │ WebSocket, broadcast
                 v
          MonitoringClient (logs every READING / ALARM)
          MonitoringDashboard (browser: tables per type + alarm popups)
```

## 3. End-to-end flow of one reading

1. Sensor `t1` sends `sensor_id=t1; value=36` over UDP to `localhost:3344`.
2. The WarehouseService parses and validates the packet (strict format, numeric value). The port gives the sensor type and unit, which are stored with the reading (W-D42). Invalid packets are logged at WARN and dropped.
3. In one transaction, the warehouse stores the reading in `warehouse.readings` (UUID v7 id, received time) and adds a `pending` row to `warehouse.outbox`.
4. The outbox poller reads pending rows, joins `readings` and `sensor` to get the type and unit, and publishes JSON to `readings_sensor_temperature_topic` with key `w1:t1`.
5. Central's `@KafkaListener` receives the record. ReadingProcessor validates it and looks up the threshold for `w1` + `t1`. It converts the value to the threshold's unit if needed and compares it with the threshold.
6. Central logs `Reading w1 t1 TEMPERATURE = 36 CELSIUS ...` at INFO. Because 36 > 35, it also logs at WARN:
   `******* w1 t1 sensor value 36 CELSIUS has crossed threshold 35 CELSIUS on <receivedAt> *******`
7. Central pushes a `READING` message, then an `ALARM` message for the same `readingId`, to every connected WebSocket client and commits the Kafka offset.
8. MonitoringClient logs both messages it received. The MonitoringDashboard adds a row to Temperature → Readings and Temperature → Alarms and opens an alarm popup in the top-right corner.

## 4. Components

### 4.1 Sensor simulators – TemperatureSensor, HumiditySensor

**Role:** test tools only, not part of the core solution: they stand in for real devices to simulate readings and generate load. Each app sends integer readings over UDP at a fixed interval for each sensor.

| Aspect | Decision |
|---|---|
| Stack | Java 21, Maven, plain Java (no Spring), Reactor Netty `UdpClient`, SLF4J + Logback, JUnit 5 + AssertJ (S-D33–D35) |
| Layout | Two separate projects, each with 2 sensors: t1 and t2 send to 3344, h1 and h2 send to 3355 (S-D5, S-D6, S-D21) |
| Scheduling | One `Flux.interval` per sensor. Intervals: t1 2 min, t2 3 min, h1 4 min, h2 5 min (S-D22) |
| Values | Each tick moves the value by exactly ±variance, with weighted odds (`nudgeProbability`) that push it towards the threshold. The value rises to a peak of threshold + variance, falls back to the start value, and repeats. It is clamped to min and max (S-D10, S-D23, S-D38) |
| Config | `sensor.properties`, with every setting listed for every sensor. The host is fixed to `localhost` (S-D19, S-D24) |
| Errors | A failed send is logged at ERROR and the stream continues. The failure rate is configurable for testing, 10% by default (S-D18, S-D32) |
| Testing aid | `DummyReceiverApp` on 3344 or 3355 logs the packets it receives; stop the WarehouseService first (S-D29) |

### 4.2 WarehouseService

**Role:** a collector and gateway for one warehouse (`warehouse.id=w1`). It receives UDP packets, validates them, keeps the reading history, and publishes readings to Kafka reliably. It does **not** check thresholds (W-D2).

| Aspect | Decision |
|---|---|
| Stack | Spring Boot 3.5, Java 21, Maven, Spring Data JPA, Liquibase, Spring Kafka, Lombok (W-D1, W-D14) |
| UDP | Two Reactor Netty `UdpServer`s on 3344 and 3355, with configurable host and ports. The sensor type comes from the port (W-D4–D7) |
| Validation | Strict brief format (a trailing line ending is accepted), and the value must be numeric (decimals allowed). Any sensor id is accepted; the port decides type and unit (W-D42). Invalid packets get a WARN log (payload cut to 100 characters) and are dropped (W-D8–D11, W-D31) |
| Threading | The Netty event loop never blocks. The JPA save runs on virtual threads through `Mono.fromCallable(...).subscribeOn(...)`, and a per-packet `onErrorResume` keeps the listener alive (W-D22–D25) |
| Storage | PostgreSQL, schema `warehouse`, with tables `readings` (UUID v7, `sensor_type` and `unit` stored at receive time, `value` as VARCHAR) and `outbox`. Unit per port in config: CELSIUS (3344), PERCENT (3355). No unit conversion (W-D27–D35) |
| Reliability | Outbox pattern: the reading row and the outbox row are written in one transaction (W-D18) |
| Publishing | The outbox poller runs every 1 s and reads batches of 200 rows that are due. It sends in parallel, one attempt per row. A broker or network failure keeps the row `pending` and retries it after 1 s, 2 s, 4 s … up to 60 s, until Kafka is back. Only a message that can never be sent (not serialisable, too large) is marked `failed` and copied to `<topic>_dlq`. A row still unsent after 24 h is marked `failed` with an ERROR log. Rows stuck `in_progress` for over 10 s go back to pending (W-§8, W-D40) |
| Kafka contract | One topic per sensor type, `readings_sensor_<type>_topic`, key `<warehouseId>:<sensorId>`, JSON `{readingId, warehouseId, sensorId, sensorType, value, unit, receivedAt}` (W-§8, C-D36, C-D39) |
| Health | Actuator provides `health` (W-D39). The sensor table and its refresh endpoint were removed (W-D42) |

### 4.3 Kafka

**Role:** the durable hand-off between warehouses and Central. Readings survive while Central is down, and several warehouses can publish to the same topics.

- The warehouse creates the topics with `KafkaAdmin`.
- Central reads only the two main topics. The DLQ topics are not consumed (C-D13).
- With the key `w1:t1`, each physical sensor's readings stay in order on one partition (C-D39).

### 4.4 CentralMonitoringService

**Role:** owns the thresholds and the alarm logic for all warehouses. It logs every reading and alarm (the output the brief asks for) and streams them live over WebSocket. It has no database (C-D5).

| Aspect | Decision |
|---|---|
| Stack | Spring Boot 3.5, Spring Kafka `@KafkaListener`, Spring WebFlux (WebSocket), Java 21 virtual threads app-wide. Reactor Kafka was rejected because it is discontinued (C-D12, C-D22, C-D23) |
| Consuming | Group `central-monitoring-service`. Offsets are committed per record after processing (`AckMode.RECORD`), which is at-least-once, so duplicates are accepted. `auto.offset.reset=earliest`. One ordered consumer thread by default, configurable (C-D14–D17, C-D20, C-D21, C-D32, C-D33) |
| Bad input | Unparseable JSON, missing fields, unknown units and non-numeric values are logged and skipped without retry. Other errors are retried 3 times with 3 s between tries, then logged and skipped (C-D18, C-D19, C-D27, C-D31) |
| Thresholds | Required default per sensor type (`central.thresholds.defaults[...]`): TEMPERATURE 35 CELSIUS, HUMIDITY 50 PERCENT. Optional override per warehouse + sensor (`central.thresholds.overrides[...]`) wins over the default. Only a sensor type with no default gets a WARN log and is pushed as READING without a check (C-D25, C-D38) |
| Check | The value is converted to the threshold's unit (CELSIUS, FAHRENHEIT, PERCENT). An ALARM needs a value **strictly greater** than the threshold, and every reading above it raises its own alarm (C-D26–D28) |
| Late data | Every reading above its threshold raises an ALARM, however late it arrives (restart, lag, outbox backlog, replay after an offset reset). The alarm carries `receivedAt`, so the client decides how to show an old one (C-D30) |
| Alarm output | WARN line, for example `******* w1 t1 sensor value 100 FAHRENHEIT (37.8 CELSIUS) has crossed threshold 35 CELSIUS on <receivedAt> *******` (C-D29) |
| Live feed | Each message is emitted into a Reactor sink and broadcast to every client on `ws://<host>:9000/ws/readings`. Messages sent while no client is connected are lost from the feed, which is accepted (C-D4, C-D8, C-D22, C-D34, C-D35) |
| Feed message | `messageType` (READING or ALARM), `readingId`, `warehouseId`, `sensorId`, `sensorType`, `value`, `unit`, `receivedAt`. Every valid reading is sent as a READING; a reading above its threshold is also sent as an ALARM right after it, which also carries `threshold` and `thresholdUnit` (C-D7) |

### 4.5 MonitoringClient

**Role:** stands in for a frontend. It connects to Central's WebSocket and logs every READING and ALARM it receives.

| Aspect | Decision |
|---|---|
| Stack | Plain Java 21, Reactor Netty `HttpClient.websocket()` (C-D9, C-D11) |
| Config | `client.properties`: `central.ws.url=ws://localhost:9000/ws/readings` (C-D9) |
| Reconnect | Exponential backoff of 3 s, 6 s and 12 s. After the third failure it logs an error and stops. A successful connection resets the count. These values are hard-coded, as a deliberate exception for a test client (C-D10) |

### 4.6 MonitoringDashboard

**Role:** a browser view of Central's live feed. Like the MonitoringClient it only reads the WebSocket; it is not part of the core.

| # | Aspect | Decision |
|---|---|---|
| UI-D1 | Stack | Plain HTML, CSS and JavaScript in one page, no framework and no build step |
| UI-D2 | Location | Its own top-level folder `MonitoringDashboard/`, served separately from Central (Central stays backend-only) |
| UI-D3 | Serving | `nginx:1.27-alpine` container in Docker Compose on port 3000. Without Docker, `index.html` can be opened directly in a browser |
| UI-D4 | Config | `config.js` read at runtime: `wsUrl` (default `ws://localhost:9000/ws/readings`) and `maxEntries`. In Docker it is regenerated on start from `DASHBOARD_WS_URL` and `DASHBOARD_MAX_ENTRIES`. The URL must be reachable from the browser, so Compose uses `localhost:9000` |
| UI-D5 | Layout and retention | Tabs Temperature and Humidity, each with Readings and Alarms sub-tabs. Tables show the newest row on top and keep the last 200 rows each (configurable). A refresh starts empty, because the feed has no history (C-D4) |
| UI-D6 | Alarm popups | One popup per ALARM, stacked in the top-right corner (newest on top), each stays until the user closes it. The stack scrolls when it is taller than the screen |
| UI-D7 | Reconnect | Same as the MonitoringClient (C-D10): retry after 3 s, 6 s, 12 s, then stop and show "Disconnected" (refresh to try again). A successful connect resets the count. Hard-coded |
| UI-D8 | Readings view | Tables only (received at, warehouse, sensor, value + unit; alarms add the threshold). No charts |

Central needs no change: browsers do not apply CORS to WebSockets, and Central's WebFlux handler does not check the `Origin` header. Feed values are inserted as text (never as HTML).

## 5. Cross-cutting choices

| Topic | Choice |
|---|---|
| Reactive | Reactor Netty at the UDP edges (sensors and warehouse) and in the WebSocket client, and WebFlux plus a Reactor sink for Central's feed. The Kafka consumer is blocking code on virtual threads: Kafka's poll blocks at its core, and Reactor Kafka is discontinued (C-D12) |
| Virtual threads | Used for the warehouse's DB writes and for Central's Kafka listener. The pinning check (`-Djdk.tracePinnedThreads=full`) found no pinning in either service |
| Configuration | Settings are configurable by default, through properties files. Exceptions: the sensor host (`localhost`) and the client's retry values |
| Delivery guarantees | UDP may lose packets, which the brief accepts. From the warehouse DB commit onwards, the outbox, Kafka and per-record commits give at-least-once delivery, so a crash can produce a duplicate log line or alarm |
| Logging | SLF4J + Logback. Readings are logged at INFO, alarms at WARN, invalid input at WARN, and failed sends and skipped records at ERROR |
| Testing | JUnit 5, AssertJ and Mockito. The warehouse uses H2 with a `warehouse` schema, and Central uses embedded Kafka. JaCoCo HTML reports are in every project, and each project is above 80% line coverage |

## 6. Ports and endpoints

| Component | Port / endpoint |
|---|---|
| TemperatureSensor → warehouse | UDP 3344 (dummy receiver: same port) |
| HumiditySensor → warehouse | UDP 3355 (dummy receiver: same port) |
| WarehouseService HTTP | 8080: `GET /actuator/health` |
| PostgreSQL | 5432, database `postgres`, schema `warehouse` |
| Kafka | 9092 (local broker) |
| Second warehouse (profile `w2`) | UDP 4344 / 4355, HTTP 8081, database `warehouse_w2` (W-D41) |
| CentralMonitoringService WebSocket | 9000, `/ws/readings` |
| MonitoringDashboard (Docker) | 3000: `http://localhost:3000` |

## 7. Start order for a local run

Everything except the sensors also runs with one command, `docker compose up -d --build` from the repo root: `docker-compose.yml` builds the WarehouseService, Central and MonitoringClient images (multi-stage Dockerfile in each project) and the MonitoringDashboard image (nginx) and starts them in this order with health checks, next to `postgres:16` and `apache/kafka:3.9.1` (KRaft). The sensors keep sending to `localhost:3344/3355`, which is mapped to the warehouse container. `docker compose up -d postgres kafka` starts only the infrastructure. See the root README.

1. PostgreSQL and Kafka (Docker, as above, or local installs)
2. WarehouseService (runs the Liquibase migrations and creates the topics)
3. CentralMonitoringService
4. MonitoringClient and MonitoringDashboard
5. TemperatureSensor and HumiditySensor

Step-by-step test of the complete flow (manual UDP commands, expected logs, Fahrenheit, DB and Kafka checks): root [README.md](README.md#test-the-complete-flow).

## 8. Known limits and future improvements

- One instance per warehouse (a second warehouse `w2` is supported, W-D41). Several instances of the *same* warehouse would need the poller to coordinate, for example with ShedLock or `FOR UPDATE SKIP LOCKED`.
- No alert when a sensor stops sending (staleness).
- The unit is fixed per UDP port (CELSIUS / PERCENT); a unit inside the packet is a future improvement. Unknown sensor ids are accepted (no allow-list, W-D42).
- Bad-packet logging is not rate-limited.
- The live feed has no catch-up for clients that were disconnected.
