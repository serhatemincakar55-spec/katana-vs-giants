const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const net = require("node:net");
const path = require("node:path");
const { after, before, test } = require("node:test");

let server;
let base;

async function post(route, body) {
  const response = await fetch(`${base}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  return { status: response.status, data: await response.json() };
}

async function createRoom() {
  const response = await post("/api/rooms", { name: "Host" });
  assert.equal(response.status, 201);
  return response.data;
}

async function readUntil(reader, needle) {
  let text = "";
  const deadline = Date.now() + 3000;
  while (!text.includes(needle) && Date.now() < deadline) {
    let timer;
    const next = await Promise.race([
      reader.read(),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), deadline - Date.now()); })
    ]);
    clearTimeout(timer);
    assert.ok(next, `timed out waiting for ${needle}`);
    if (next.done) break;
    text += new TextDecoder().decode(next.value);
  }
  assert.ok(text.includes(needle), `expected event ${needle}`);
  return text;
}

before(async () => {
  const reservation = net.createServer();
  await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    env: { ...process.env, PORT: String(port) },
    stdio: "ignore"
  });
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      const response = await fetch(base);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Game server did not start");
});

after(() => {
  server?.kill("SIGTERM");
});

test("room capacity and host-only game-state publishing are enforced", async () => {
  const host = await createRoom();
  const joined = [];
  for (let index = 0; index < 3; index++) {
    const result = await post(`/api/rooms/${host.room}/join`, { name: `Player ${index + 2}` });
    assert.equal(result.status, 200);
    joined.push(result.data);
  }
  assert.equal((await post(`/api/rooms/${host.room}/join`, { name: "Extra" })).status, 409);
  assert.equal((await post(`/api/rooms/${host.room}/start`, { playerId: host.playerId })).status, 409);
  for (const player of [host, ...joined]) {
    const response = await fetch(`${base}/api/rooms/${host.room}/status?player=${player.playerId}`);
    assert.equal(response.status, 200);
    assert.equal((await post(`/api/rooms/${host.room}/ready`, {
      playerId: player.playerId,
      ready: true
    })).status, 200);
  }
  assert.equal((await post(`/api/rooms/${host.room}/start`, { playerId: joined[0].playerId })).status, 403);
  assert.equal((await post(`/api/rooms/${host.room}/start`, { playerId: host.playerId })).status, 200);

  const snapshot = {
    running: true,
    wave: 1,
    score: 0,
    hp: 100,
    players: [{ id: host.playerId, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, hp: 100 }],
    monsters: []
  };
  assert.equal((await post(`/api/rooms/${host.room}/event`, {
    playerId: joined[0].playerId,
    type: "state",
    data: snapshot
  })).status, 403);
  assert.equal((await post(`/api/rooms/${host.room}/event`, {
    playerId: host.playerId,
    type: "state",
    data: snapshot
  })).status, 202);
});

test("room start is delivered to connected players over server-sent events", async () => {
  const host = await createRoom();
  const guest = (await post(`/api/rooms/${host.room}/join`, { name: "Guest" })).data;
  const hostStream = await fetch(`${base}/api/rooms/${host.room}/events?player=${host.playerId}`);
  const guestStream = await fetch(`${base}/api/rooms/${host.room}/events?player=${guest.playerId}`);
  assert.equal(hostStream.status, 200);
  assert.equal(guestStream.status, 200);
  const hostReader = hostStream.body.getReader();
  const guestReader = guestStream.body.getReader();
  try {
    assert.equal((await post(`/api/rooms/${host.room}/start`, { playerId: host.playerId })).status, 409);
    assert.equal((await post(`/api/rooms/${host.room}/ready`, {
      playerId: guest.playerId,
      ready: true
    })).status, 200);
    assert.equal((await post(`/api/rooms/${host.room}/ready`, {
      playerId: host.playerId,
      ready: true
    })).status, 200);
    assert.equal((await post(`/api/rooms/${host.room}/start`, { playerId: host.playerId })).status, 200);
    await readUntil(guestReader, '"type":"start"');
    await readUntil(hostReader, '"type":"start"');
    assert.equal((await post(`/api/rooms/${host.room}/event`, {
      playerId: guest.playerId,
      type: "player",
      data: { x: 1.8, y: 0, z: 0, yaw: 0, pitch: 0, hp: 100 }
    })).status, 202);
    const hostStatusResponse = await fetch(`${base}/api/rooms/${host.room}/status?player=${host.playerId}`);
    assert.equal(hostStatusResponse.status, 200);
    const hostStatus = await hostStatusResponse.json();
    assert.equal(hostStatus.started, true);
    assert.equal(hostStatus.players.find((player) => player.id === guest.playerId).x, 1.8);
    const attack = { x: 2, y: 0, z: 3, yaw: 1, pitch: 0, hp: 100 };
    assert.equal((await post(`/api/rooms/${host.room}/event`, {
      playerId: guest.playerId,
      type: "attack",
      data: attack
    })).status, 202);
    const relayed = await readUntil(hostReader, '"type":"attack"');
    assert.match(relayed, new RegExp(guest.playerId));
    const snapshot = {
      running: true,
      wave: 2,
      score: 10,
      hp: 90,
      players: [
        { id: host.playerId, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, hp: 90 },
        { id: guest.playerId, x: 1.8, y: 0, z: 0, yaw: 0, pitch: 0, hp: 90 }
      ],
      monsters: [{ id: "monster-1", type: "goblin", x: 8, z: 2, yaw: 0, hp: 12, max: 12 }]
    };
    assert.equal((await post(`/api/rooms/${host.room}/event`, {
      playerId: host.playerId,
      type: "state",
      data: snapshot
    })).status, 202);
    const shared = await readUntil(guestReader, '"type":"state"');
    assert.match(shared, /"wave":2/);
    assert.match(shared, /"monster-1"/);
    const guestStatusResponse = await fetch(`${base}/api/rooms/${host.room}/status?player=${guest.playerId}`);
    assert.equal(guestStatusResponse.status, 200);
    const guestStatus = await guestStatusResponse.json();
    assert.equal(guestStatus.snapshot.wave, 2);
    assert.equal(guestStatus.snapshot.monsters[0].id, "monster-1");
  } finally {
    await hostReader.cancel();
    await guestReader.cancel();
  }
});
