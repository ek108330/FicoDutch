const { monitorEventLoopDelay, performance } = require("node:perf_hooks");

const latencyLimits = [0.1, 0.25, 0.5, 1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1000, 2500, 5000, 10000];
const eventName = /^[256](?:\d+-)?\d*\["([a-z:-]{1,48})"/;
const allowedEvents = new Set((
  "friends:changed friends:presence rewards:updated hubs:update hubs:watch hubs:snapshot hubs:delta network:latency " +
  "hub:add-bot hub:admission hub:admission-decision hub:backup-confirmed hub:backup-ready hub:backup-round hub:cancel-admission " +
  "hub:cancel-round-start hub:card-blocked hub:chat-history hub:chat-typing hub:chat-watch hub:checkpoint hub:create hub:created " +
  "hub:closed hub:ended hub:error hub:finish hub:friend-invitation hub:friend-invitation-closed hub:friend-invitation-decision " +
  "hub:host-ready hub:interrupt hub:invite-friends hub:join hub:joined hub:leave hub:left hub:lobby-chat hub:outgoing-invitation hub:outgoing-invitations hub:pause " +
  "hub:peer-relay hub:peer-signal hub:preview hub:preview-watch hub:promotion hub:rate-rounds hub:remove-guest hub:requests " +
  "hub:restart hub:resume hub:round-option hub:round-results hub:round-start hub:round-variants hub:start hub:state hub:theme hub:update-settings"
).split(" "));
const enginePackets = new Set(["open", "close", "ping", "pong", "upgrade", "noop", "error"]);
const methods = new Set(["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]);
const staticTypes = new Set(["js", "css", "html", "webp", "png", "jpg", "jpeg", "svg", "ico", "woff2", "mp3", "webm", "txt"]);
const encodings = new Set(["br", "gzip", "deflate", "zstd", "identity"]);

function bytes(data, encoding) {
  if (typeof data === "string") return Buffer.byteLength(data, typeof encoding === "string" ? encoding : undefined);
  return data?.byteLength ?? 0;
}

function httpRoute(request) {
  if (typeof request.route?.path === "string") return request.route.path;
  if (Array.isArray(request.route?.path)) return "client:route";
  const [pathname, query] = request.url.split("?", 2);
  if (pathname === "/socket.io/") {
    const transport = new URLSearchParams(query).get("transport");
    return transport === "polling" ? "engine:polling" : "engine:other";
  }
  if (pathname === "/" || pathname === "/index.html") return "client:index";
  const directory = pathname.startsWith("/assets/") ? "assets" : pathname.startsWith("/audio/") ? "audio" : "";
  if (directory) {
    const type = pathname.slice(pathname.lastIndexOf(".") + 1);
    return `/${directory}/*.${staticTypes.has(type) ? type : "other"}`;
  }
  return pathname.startsWith("/api/") ? "api:other" : "other";
}

function sqlKind(sql, result) {
  const command = result?.command ?? /^\s*([a-z]+)/i.exec(sql)?.[1]?.toUpperCase();
  if (command === "SELECT" || command === "SHOW") return "read";
  if (["INSERT", "UPDATE", "DELETE", "MERGE", "TRUNCATE"].includes(command)) return "write";
  if (["BEGIN", "COMMIT", "ROLLBACK"].includes(command)) return "transaction-control";
  if (command === "WITH") {
    return /\b(?:INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+\w+\s+SET|MERGE\s+INTO)\b/i.test(sql) ? "write" : "read";
  }
  return "other";
}

function createMetrics({ interval = process.env.FICODUTCH_METRICS_INTERVAL_SECONDS ??
  (process.env.RENDER_EXTERNAL_URL ? 300 : 0), revision, log = console.log } = {}) {
  const seconds = Number(interval);
  if (!Number.isInteger(seconds) || seconds < 5 || seconds > 3600) return;

  const loop = monitorEventLoopDelay({ resolution: 20 });
  loop.enable();
  let groups = new Map();
  let windowStarted = performance.now();
  let usage = process.cpuUsage();
  let utilization = performance.eventLoopUtilization();
  const sockets = new Map();
  let tcp = { inBytes: 0, outBytes: 0, opened: 0, closed: 0 };
  let engine;
  let database = "disabled";
  let pool;

  function row(group, label) {
    let rows = groups.get(group);
    if (!rows) groups.set(group, rows = new Map());
    let value = rows.get(label);
    if (!value) rows.set(label, value = { count: 0 });
    return value;
  }

  function add(row, key, amount) {
    row[key] = (row[key] ?? 0) + amount;
  }

  function duration(row, ms) {
    row.totalMs = (row.totalMs ?? 0) + ms;
    row.maxMs = Math.max(row.maxMs ?? 0, ms);
    row.latency ??= Array(latencyLimits.length + 1).fill(0);
    let index = 0;
    while (index < latencyLimits.length && ms > latencyLimits[index]) index++;
    row.latency[index]++;
  }

  function timed(group, label, work, sql) {
    const started = performance.now();
    function finish(failed, result) {
      const kind = sql === undefined ? label : sqlKind(sql, result);
      const sample = row(group, kind);
      sample.count++;
      duration(sample, performance.now() - started);
      if (failed) add(sample, "errors", 1);
      if (sql === undefined) return;
      const affected = kind === "read" ? result?.rows?.length : result?.affectedRows;
      add(sample, "rows", result?.rowCount ?? affected ?? 0);
      if (/\bFOR\s+(?:NO\s+KEY\s+)?(?:UPDATE|SHARE)\b/i.test(sql)) add(sample, "lockingReads", 1);
    }

    try {
      const result = work();
      if (result?.then) {
        return result.then((value) => { finish(false, value); return value; },
          (error) => { finish(true); throw error; });
      }
      finish(false, result);
      return result;
    } catch (error) {
      finish(true);
      throw error;
    }
  }

  function watchRequest(request, response) {
    const start = performance.now();
    const method = methods.has(request.method) ? request.method : "other";
    let inbound = 0;
    let outbound = 0;
    const declared = request.headers["content-length"];
    if (declared === undefined && request.headers["transfer-encoding"]) {
      // Observe bytes consumed by the application without putting the request in flowing mode.
      const emit = request.emit;
      request.emit = function (event, ...args) {
        if (event === "data") inbound += bytes(args[0]);
        return emit.call(this, event, ...args);
      };
    } else {
      inbound = Number(declared) || 0;
    }
    const write = response.write;
    const end = response.end;
    response.write = function (chunk, encoding, ...args) {
      outbound += bytes(chunk, encoding);
      return write.call(this, chunk, encoding, ...args);
    };
    response.end = function (chunk, encoding, ...args) {
      outbound += bytes(chunk, encoding);
      return end.call(this, chunk, encoding, ...args);
    };
    response.once("close", () => {
      const status = response.headersSent ? response.statusCode : 0;
      const sample = row("http", `${method} ${httpRoute(request)} ${status}`);
      sample.count++;
      add(sample, "inBytes", inbound);
      const bodyAllowed = method !== "HEAD" && status >= 200 && status !== 204 && status !== 304;
      add(sample, "outBytes", bodyAllowed ? outbound : 0);
      sample.maxInBytes = Math.max(sample.maxInBytes ?? 0, inbound);
      sample.maxOutBytes = Math.max(sample.maxOutBytes ?? 0, bodyAllowed ? outbound : 0);
      if (request.headers.range) add(sample, "rangeRequests", 1);
      if (!response.writableFinished) add(sample, "aborted", 1);
      if (bodyAllowed && outbound) {
        const encoding = response.getHeader("Content-Encoding") ?? "identity";
        add(sample, encodings.has(encoding) ? encoding : "otherEncoding", 1);
      }
      duration(sample, performance.now() - start);
    });
  }

  function watchPackets(socket, event, direction) {
    let attachments = 0;
    let attachmentLabel;
    socket.on(event, ({ type, data }) => {
      const transport = socket.transport.name === "websocket" ? "websocket" : "polling";
      const group = `${direction}:${transport}`;
      const binary = type === "message" && typeof data !== "string";
      const size = bytes(data) + (binary ? 0 : 1);
      const packet = row("engine", `${group}:${type === "message" || enginePackets.has(type) ? type : "other"}`);
      packet.count++;
      add(packet, "bytes", size);
      packet.maxBytes = Math.max(packet.maxBytes ?? 0, size);
      if (direction === "out") packet.maxQueuedPackets = Math.max(packet.maxQueuedPackets ?? 0, socket.writeBuffer.length + 1);
      if (type !== "message") return;
      if (binary) {
        if (attachments > 0) attachments--;
        const sample = row("socket", `${group}:${attachmentLabel ?? "binary"}`);
        add(sample, "attachments", 1);
        add(sample, "bytes", size);
        sample.maxFrameBytes = Math.max(sample.maxFrameBytes ?? 0, size);
        if (!attachments) attachmentLabel = undefined;
        return;
      }
      const candidate = eventName.exec(data)?.[1];
      const header = /^[56](\d+)-/.exec(data);
      const label = allowedEvents.has(candidate) ? candidate :
        /^[36]/.test(data) ? "ack" : /^[01]/.test(data) ? "session" : "other";
      attachments = header ? Number(header[1]) : 0;
      attachmentLabel = attachments ? label : undefined;
      const sample = row("socket", `${group}:${label}`);
      sample.count++;
      add(sample, "bytes", size);
      sample.maxFrameBytes = Math.max(sample.maxFrameBytes ?? 0, size);
    });
  }

  function captureSocket(socket) {
    const previous = sockets.get(socket);
    const incoming = socket.bytesRead;
    const outgoing = socket.bytesWritten;
    tcp.inBytes += incoming - previous[0];
    tcp.outBytes += outgoing - previous[1];
    previous[0] = incoming;
    previous[1] = outgoing;
  }

  function attach(server, io) {
    engine = io.engine;
    server.prependListener("request", watchRequest);
    server.on("connection", (socket) => {
      sockets.set(socket, [0, 0]);
      tcp.opened++;
      socket.once("close", () => {
        captureSocket(socket);
        sockets.delete(socket);
        tcp.closed++;
      });
    });
    engine.on("connection", (socket) => {
      watchPackets(socket, "packet", "in");
      watchPackets(socket, "packetCreate", "out");
    });
  }

  function flush() {
    const now = performance.now();
    const elapsedMs = now - windowStarted;
    windowStarted = now;
    const cpu = process.cpuUsage();
    const cpuMs = (cpu.user - usage.user + cpu.system - usage.system) / 1000;
    usage = cpu;
    const currentUtilization = performance.eventLoopUtilization();
    const eventLoopUtilization = performance.eventLoopUtilization(currentUtilization, utilization).utilization;
    utilization = currentUtilization;
    const eventLoopDelayMs = Object.fromEntries([50, 95, 99].map((p) => [p, loop.count ? loop.percentile(p) / 1e6 : null]));
    loop.reset();
    for (const socket of sockets.keys()) captureSocket(socket);
    const data = {
      type: "ficodutch-metrics", version: 1, revision, at: new Date().toISOString(), elapsedMs,
      process: { cpuMs, cpuPercent: 100 * cpuMs / elapsedMs, ...process.memoryUsage(), eventLoopUtilization, eventLoopDelayMs },
      tcp: { ...tcp, active: sockets.size }, connections: engine?.clientsCount ?? 0,
      database, pool: pool && { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount },
      latencyLimitsMs: latencyLimits,
      ...Object.fromEntries([...groups].map(([group, rows]) => [group, Object.fromEntries(rows)])),
    };
    groups = new Map();
    tcp = { inBytes: 0, outBytes: 0, opened: 0, closed: 0 };
    log(JSON.stringify(data));
    return data;
  }

  const timer = setInterval(flush, seconds * 1000).unref();
  return {
    attach, flush,
    stop() { clearInterval(timer); loop.disable(); },
    database(kind, pgPool) { database = kind; pool = pgPool; },
    query: (source) => (sql, ...args) => timed("sql", "", () => source.query(sql, ...args), sql),
    acquire: (work) => timed("sqlPool", "acquire", work),
    transaction: (work) => timed("sqlTransactions", "transaction", work),
    on: (socket) => (event, handler) => socket.on(event, (...args) => timed("handlers", event, () => handler(...args))),
  };
}

module.exports = { createMetrics };
