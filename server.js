const http = require("node:http");
const { randomInt, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const root = __dirname;
const port = Number(process.env.PORT) || 3000;
const rooms = new Map();
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const types = new Set(["goblin", "demon", "giant", "boss", "frost", "reaper", "blood"]);
const powers = new Set(["air", "stomp", "ice", "leech"]);
const maxBody = 32 * 1024;

function roomCode() {
  let code;
  do {
    code = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join("");
  } while (rooms.has(code));
  return code;
}

function sendJson(res, status, value) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
}

function send(room, type, data, exceptId) {
  const message = `data: ${JSON.stringify({ type, data })}\n\n`;
  for (const [id, stream] of room.streams) {
    if (id !== exceptId && !stream.destroyed && stream.writable) stream.write(message);
  }
}

function lobby(room) {
  return {
    hostId: room.hostId,
    started: room.started,
    players: [...room.players.values()].map((player) => ({
      ...player.state,
      id: player.id,
      name: player.name,
      online: player.online,
      ready: player.ready
    }))
  };
}

function broadcastLobby(room) {
  send(room, "lobby", lobby(room));
}

function numeric(value, min, max) {
  return Number.isFinite(value) && value >= min && value <= max;
}

function validPlayerState(value) {
  return value && numeric(value.x, -60, 60) && numeric(value.y, 0, 60) &&
    numeric(value.z, -60, 60) && numeric(value.yaw, -100, 100) &&
    numeric(value.pitch, -2, 2) && numeric(value.hp, 0, 100);
}

function validSnapshot(value) {
  if (!value || !Number.isInteger(value.wave) || value.wave < 0 ||
      !numeric(value.score, 0, 1_000_000_000) || !numeric(value.hp, 0, 100) ||
      !Array.isArray(value.monsters) || value.monsters.length > 40 ||
      !Array.isArray(value.players) || value.players.length > 4) return false;
  return value.monsters.every((monster) => types.has(monster.type) &&
    typeof monster.id === "string" && monster.id.length <= 64 &&
    numeric(monster.x, -100, 100) && numeric(monster.z, -100, 100) &&
    numeric(monster.yaw, -100, 100) && numeric(monster.hp, 0, 10000) &&
    numeric(monster.max, 1, 10000)) &&
    value.players.every((player) => typeof player.id === "string" && validPlayerState(player));
}

async function readJson(req) {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > maxBody) throw Object.assign(new Error("Request too large"), { status: 413 });
  }
  try {
    return JSON.parse(body || "{}");
  } catch {
    throw Object.assign(new Error("Invalid JSON body"), { status: 400 });
  }
}

function getRoom(code) {
  return rooms.get(String(code || "").toUpperCase());
}

function handleApi(req, res, url) {
  if (req.method === "POST" && url.pathname === "/api/rooms") {
    readJson(req).then(({ name }) => {
      const room = {
        code: roomCode(),
        hostId: randomUUID(),
        started: false,
        players: new Map(),
        streams: new Map(),
        snapshot: null,
        touched: Date.now()
      };
      const player = { id: room.hostId, name: cleanName(name), online: false, ready: false, lastSeen: Date.now(), lastAttack: 0, state: null };
      room.players.set(player.id, player);
      rooms.set(room.code, room);
      sendJson(res, 201, { room: room.code, playerId: player.id, hostId: room.hostId, started: false });
    }).catch((error) => sendJson(res, error.status || 400, { error: error.message }));
    return true;
  }

  const joinMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]{6})\/join$/i);
  if (req.method === "POST" && joinMatch) {
    readJson(req).then(({ name }) => {
      const room = getRoom(joinMatch[1]);
      if (!room) return sendJson(res, 404, { error: "Room not found" });
      if (room.players.size >= 4) return sendJson(res, 409, { error: "Room is full (maximum 4 players)" });
      const player = { id: randomUUID(), name: cleanName(name), online: false, ready: false, lastSeen: Date.now(), lastAttack: 0, state: null };
      room.players.set(player.id, player);
      room.touched = Date.now();
      sendJson(res, 200, { room: room.code, playerId: player.id, hostId: room.hostId, started: room.started });
      broadcastLobby(room);
    }).catch((error) => sendJson(res, error.status || 400, { error: error.message }));
    return true;
  }

  const roomMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]{6})\/(events|status|ready|start|leave|event)$/i);
  if (!roomMatch) return false;
  const room = getRoom(roomMatch[1]);
  if (!room) {
    sendJson(res, 404, { error: "Room not found" });
    return true;
  }

  if (req.method === "GET" && roomMatch[2] === "events") {
    const id = url.searchParams.get("player");
    const player = room.players.get(id);
    if (!player) {
      sendJson(res, 403, { error: "Player is not in this room" });
      return true;
    }
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no"
    });
    res.write("retry: 1500\n\n");
    room.streams.get(id)?.end();
    room.streams.set(id, res);
    player.online = true;
    player.lastSeen = Date.now();
    room.touched = Date.now();
    const heartbeat = setInterval(() => {
      if (!res.destroyed && res.writable) res.write(": heartbeat\n\n");
    }, 15_000);
    res.write(`data: ${JSON.stringify({ type: "hello", data: { ...lobby(room), snapshot: room.snapshot } })}\n\n`);
    broadcastLobby(room);
    res.on("close", () => {
      clearInterval(heartbeat);
      if (room.streams.get(id) !== res) return;
      room.streams.delete(id);
      const current = room.players.get(id);
      if (current) current.online = false;
      if (room.hostId === id) {
        const nextHost = [...room.players.values()].find((candidate) => candidate.online);
        if (nextHost) room.hostId = nextHost.id;
      }
      broadcastLobby(room);
    });
    return true;
  }

  if (req.method === "GET" && roomMatch[2] === "status") {
    const player = room.players.get(url.searchParams.get("player"));
    if (!player) {
      sendJson(res, 403, { error: "Player is not in this room" });
      return true;
    }
    player.online = true;
    player.lastSeen = Date.now();
    room.touched = Date.now();
    sendJson(res, 200, { ...lobby(room), snapshot: room.snapshot });
    return true;
  }

  if (req.method !== "POST") {
    sendJson(res, 405, { error: "Method not allowed" });
    return true;
  }

  readJson(req).then((body) => {
    const player = room.players.get(body.playerId);
    if (!player) return sendJson(res, 403, { error: "Player is not in this room" });
    room.touched = Date.now();
    player.lastSeen = Date.now();

    if (roomMatch[2] === "start") {
      if (player.id !== room.hostId) return sendJson(res, 403, { error: "Only the host can start the game" });
      if (![...room.players.values()].every((candidate) => candidate.online && candidate.ready)) {
        return sendJson(res, 409, { error: "Everyone must be online and ready before starting" });
      }
      room.started = true;
      send(room, "start", { hostId: room.hostId });
      return sendJson(res, 200, { ok: true });
    }

    if (roomMatch[2] === "ready") {
      if (room.started) return sendJson(res, 409, { error: "The game has already started" });
      if (typeof body.ready !== "boolean") return sendJson(res, 400, { error: "Ready state must be true or false" });
      player.ready = body.ready;
      broadcastLobby(room);
      return sendJson(res, 200, { ready: player.ready });
    }

    if (roomMatch[2] === "leave") {
      room.streams.get(player.id)?.end();
      room.streams.delete(player.id);
      room.players.delete(player.id);
      if (!room.players.size) rooms.delete(room.code);
      else {
        if (room.hostId === player.id) room.hostId = [...room.players.keys()][0];
        broadcastLobby(room);
      }
      return sendJson(res, 200, { ok: true });
    }

    if (roomMatch[2] !== "event" || typeof body.type !== "string") {
      return sendJson(res, 400, { error: "Invalid room event" });
    }

    if (body.type === "player") {
      if (!validPlayerState(body.data)) return sendJson(res, 400, { error: "Invalid player state" });
      player.state = {
        id: player.id,
        name: player.name,
        online: true,
        x: body.data.x,
        y: body.data.y,
        z: body.data.z,
        yaw: body.data.yaw,
        pitch: body.data.pitch,
        hp: body.data.hp
      };
      send(room, "player", player.state, player.id);
      return sendJson(res, 202, { ok: true });
    }

    if (body.type === "attack") {
      if (player.id === room.hostId) return sendJson(res, 202, { ok: true });
      if (!validPlayerState(body.data)) return sendJson(res, 400, { error: "Invalid attack state" });
      if (body.data.power !== undefined && !powers.has(body.data.power)) {
        return sendJson(res, 400, { error: "Invalid multiplayer power" });
      }
      if (Date.now() - player.lastAttack < 200) return sendJson(res, 429, { error: "Attack rate too high" });
      player.lastAttack = Date.now();
      const hostStream = room.streams.get(room.hostId);
      if (hostStream && !hostStream.destroyed) {
        hostStream.write(`data: ${JSON.stringify({ type: "attack", data: { ...body.data, playerId: player.id } })}\n\n`);
      }
      return sendJson(res, 202, { ok: true });
    }

    if (body.type === "state") {
      if (player.id !== room.hostId) return sendJson(res, 403, { error: "Only the host can publish game state" });
      if (!validSnapshot(body.data)) return sendJson(res, 400, { error: "Invalid game snapshot" });
      room.snapshot = body.data;
      send(room, "state", room.snapshot, player.id);
      return sendJson(res, 202, { ok: true });
    }

    return sendJson(res, 400, { error: "Unknown room event" });
  }).catch((error) => sendJson(res, error.status || 400, { error: error.message }));
  return true;
}

function cleanName(value) {
  const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, 18) : "";
  return name || "Slayer";
}

function serveFile(req, res, url) {
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
  } catch {
    res.writeHead(400);
    res.end("Invalid path");
    return;
  }
  const file = path.resolve(root, `.${pathname}`);
  if (!file.startsWith(`${root}${path.sep}`)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  fs.readFile(file, (error, content) => {
    if (error) {
      res.writeHead(error.code === "ENOENT" ? 404 : 500);
      res.end(error.code === "ENOENT" ? "Not found" : "Server error");
      return;
    }
    const extension = path.extname(file);
    const mime = extension === ".html" ? "text/html; charset=utf-8" :
      extension === ".js" ? "text/javascript; charset=utf-8" :
      extension === ".css" ? "text/css; charset=utf-8" : "application/octet-stream";
    res.writeHead(200, { "content-type": mime, "cache-control": "no-cache" });
    res.end(content);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  if (url.pathname.startsWith("/api/")) {
    if (!handleApi(req, res, url)) sendJson(res, 404, { error: "Not found" });
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { allow: "GET, HEAD" });
    res.end();
    return;
  }
  serveFile(req, res, url);
});

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    for (const [id, player] of room.players) {
      if (!player.online && now - player.lastSeen > 60_000) {
        room.players.delete(id);
        if (room.hostId === id && room.players.size) room.hostId = [...room.players.keys()][0];
      }
    }
    if (!room.players.size || now - room.touched > 30 * 60_000) {
      room.streams.forEach((stream) => stream.end());
      rooms.delete(code);
    } else {
      broadcastLobby(room);
    }
  }
}, 15_000).unref();

server.listen(port, "0.0.0.0", () => {
  console.log(`Katana vs Giants is listening on http://localhost:${port}`);
});
