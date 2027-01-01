(() => {
  const menu = document.getElementById("menu");
  const play = document.getElementById("play");
  const bridge = window.katanaBridge;
  const hostPrefix = "kvg-";
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const panel = document.createElement("section");
  panel.id = "onlinePanel";
  panel.innerHTML = `
    <h2>Online co-op</h2>
    <label class="online-label">Your name <input id="playerName" maxlength="18" value="Slayer" autocomplete="nickname"></label>
    <div class="online-actions"><button id="createRoom">Create room</button></div>
    <div class="online-actions"><input id="roomCode" maxlength="6" placeholder="ROOM CODE" aria-label="Room code"><button id="joinRoom">Join room</button></div>
    <p id="onlineStatus" role="status">Create a room or join a friend. Up to 4 players.</p>
    <p>Everyone in a room shares one arena, its waves, and monsters.</p>
    <div id="roomShare" hidden><span>Room <strong id="roomLabel"></strong></span><button id="readyButton">Ready</button><button id="copyRoom">Copy code</button><button id="leaveRoom">Leave</button></div>
    <div id="roomPlayers" aria-live="polite"></div>`;
  const styles = document.createElement("style");
  styles.textContent = `
    #onlinePanel{width:min(520px,92vw);box-sizing:border-box;padding:14px 18px;border:1px solid #eee6d366;background:#171a35e8;border-radius:8px;display:grid;gap:10px}
    #onlinePanel h2{margin:0;font-size:22px}
    .online-label{display:flex;justify-content:center;align-items:center;gap:10px}
    #onlinePanel input{font:inherit;color:#eee6d3;background:#171a35;border:1px solid #eee6d3;padding:8px 10px;min-width:0}
    #roomCode{width:125px;text-transform:uppercase;letter-spacing:.15em}
    .online-actions,#roomShare{display:flex;justify-content:center;align-items:center;gap:8px}
    #onlinePanel button{font-size:16px;padding:8px 14px}
    #onlineStatus{font-size:14px;min-height:1.5em}
    #roomShare[hidden]{display:none}
    #roomPlayers{display:flex;justify-content:center;gap:8px;flex-wrap:wrap;font-size:14px}
    .room-player{border:1px solid #eee6d366;border-radius:16px;padding:3px 10px}
    #netRoster{position:fixed;left:16px;top:82px;z-index:3;display:grid;gap:4px;pointer-events:none;text-shadow:0 2px 4px #000;font-size:14px}
    #netRoster:empty{display:none}
    @media(max-width:500px){#onlinePanel{padding:10px}#onlinePanel h2{font-size:19px}.online-actions{flex-wrap:wrap}}
  `;
  menu.append(panel);
  document.head.append(styles);
  const roster = document.createElement("div");
  roster.id = "netRoster";
  document.body.append(roster);

  const nameInput = document.getElementById("playerName");
  const codeInput = document.getElementById("roomCode");
  const status = document.getElementById("onlineStatus");
  const share = document.getElementById("roomShare");
  const roomLabel = document.getElementById("roomLabel");
  const readyButton = document.getElementById("readyButton");
  const playersEl = document.getElementById("roomPlayers");
  let peer = null;
  let roomInfo = null;
  let hostConnection = null;
  let players = new Map();
  let connections = new Map();
  let gameStarted = false;
  let busy = false;
  let snapshot = null;

  function setStatus(message) {
    status.textContent = message;
  }

  function cleanName(value) {
    return value.trim().replace(/\s+/g, " ").slice(0, 18) || "Slayer";
  }

  function makeRoomCode() {
    const bytes = crypto.getRandomValues(new Uint8Array(6));
    return [...bytes].map((byte) => alphabet[byte % alphabet.length]).join("");
  }

  function hostPeerId(code) {
    return `${hostPrefix}${code.toLowerCase()}`;
  }

  function errorMessage(error) {
    if (error?.type === "unavailable-id") return "That room code is already in use. Create a new room.";
    if (error?.type === "peer-unavailable") return "Room not found. Check the code and try again.";
    if (error?.type === "network" || error?.type === "server-error" || error?.type === "socket-error") {
      return "Could not reach PeerJS. Check the network and try again.";
    }
    return error?.message || "Multiplayer connection failed.";
  }

  function waitForPeerOpen(currentPeer) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error("Timed out connecting to PeerJS.")), 15000);
      function onOpen(id) {
        finish(null, id);
      }
      function onError(error) {
        finish(new Error(errorMessage(error)));
      }
      function finish(error, id) {
        clearTimeout(timer);
        currentPeer.off("open", onOpen);
        currentPeer.off("error", onError);
        if (error) reject(error);
        else resolve(id);
      }
      currentPeer.on("open", onOpen);
      currentPeer.on("error", onError);
    });
  }

  function send(connection, type, data = {}) {
    if (connection?.open) connection.send({ type, data });
  }

  function sendToRoom(type, data) {
    for (const connection of connections.values()) send(connection, type, data);
  }

  function roomLobby() {
    return {
      room: roomInfo.room,
      hostId: roomInfo.hostId,
      started: gameStarted,
      players: [...players.values()]
    };
  }

  function allReady() {
    const currentPlayers = [...players.values()];
    return currentPlayers.length > 0 && currentPlayers.length <= 4 &&
      currentPlayers.every((player) => player.online && player.ready);
  }

  function renderPlayers() {
    playersEl.replaceChildren();
    roster.replaceChildren();
    for (const player of players.values()) {
      const chip = document.createElement("span");
      chip.className = "room-player";
      chip.textContent = `${player.name}${player.id === roomInfo?.hostId ? " · host" : ""}${player.online ? player.ready ? " · ready" : " · not ready" : " · offline"}`;
      playersEl.append(chip);
      if (gameStarted) {
        const label = document.createElement("span");
        label.textContent = `${player.id === roomInfo?.hostId ? "★ " : ""}${player.name}`;
        roster.append(label);
      }
    }
    const localPlayer = players.get(roomInfo?.playerId);
    const canStart = !!roomInfo && bridge.isHost && allReady();
    readyButton.textContent = localPlayer?.ready ? "Not Ready" : "Ready";
    readyButton.disabled = !roomInfo || gameStarted;
    play.disabled = !!roomInfo && (!bridge.isHost || !gameStarted && !canStart);
    window.katanaCanStart = !roomInfo || gameStarted || canStart;
    if (roomInfo) {
      play.textContent = bridge.isHost
        ? gameStarted ? "Resume / Play" : canStart ? "Start Co-op" : "Waiting for everyone"
        : gameStarted ? "Waiting for host" : "Ready up to join";
    }
  }

  function applyLobby(data) {
    if (!roomInfo) return;
    roomInfo.hostId = data.hostId;
    gameStarted = !!data.started;
    players = new Map((data.players || []).map((player) => [player.id, player]));
    bridge.setLobby(data);
    share.hidden = false;
    roomLabel.textContent = roomInfo.room;
    renderPlayers();
    if (gameStarted && !bridge.isHost && !window.katanaGameRunning) {
      window.katanaGameRunning = true;
      bridge.startGame();
      if (snapshot) setTimeout(() => bridge.applySnapshot(snapshot), 50);
    }
  }

  function broadcastLobby() {
    const data = roomLobby();
    applyLobby(data);
    sendToRoom("lobby", data);
  }

  function removePlayer(id) {
    connections.delete(id);
    if (players.delete(id)) broadcastLobby();
  }

  function handleHostMessage(connection, message) {
    if (!message || typeof message.type !== "string") return;
    const id = connection.peer;
    if (message.type === "join") {
      if (players.size >= 4 && !players.has(id)) {
        send(connection, "reject", { reason: "Room is full (maximum 4 players)." });
        setTimeout(() => connection.close(), 100);
        return;
      }
      connections.set(id, connection);
      players.set(id, {
        id,
        name: cleanName(String(message.data?.name || "Slayer")),
        ready: false,
        online: true
      });
      send(connection, "joined", { ...roomLobby(), snapshot });
      broadcastLobby();
      return;
    }
    const player = players.get(id);
    if (!player) return;
    if (message.type === "ready") {
      player.ready = !!message.data?.ready;
      broadcastLobby();
    } else if (message.type === "player") {
      const state = message.data;
      if (!state || !Number.isFinite(state.x) || !Number.isFinite(state.z)) return;
      const updated = { ...player, x: state.x, y: state.y, z: state.z, yaw: state.yaw, pitch: state.pitch, hp: state.hp };
      players.set(id, updated);
      bridge.player(updated);
      sendToRoom("player", updated);
    } else if (message.type === "attack") {
      bridge.remoteAttack({ ...message.data, playerId: id });
    } else if (message.type === "leave") {
      connection.close();
    }
  }

  function attachHostConnection(connection) {
    connection.on("data", (message) => handleHostMessage(connection, message));
    connection.on("close", () => removePlayer(connection.peer));
    connection.on("error", () => setStatus("A player's connection was interrupted."));
  }

  function attachGuestConnection(connection) {
    connection.on("open", () => {
      send(connection, "join", { name: cleanName(nameInput.value) });
      setStatus("Connected. Joining room…");
    });
    connection.on("data", (message) => {
      if (!message || typeof message.type !== "string") return;
      if (message.type === "joined") {
        roomInfo.hostId = message.data.hostId;
        snapshot = message.data.snapshot || null;
        applyLobby(message.data);
        bridge.sendAttack((state) => send(hostConnection, "attack", state));
        setStatus(gameStarted ? "Co-op game in progress." : "Connected. Everyone must click Ready.");
      } else if (message.type === "lobby") {
        applyLobby(message.data);
      } else if (message.type === "player") {
        players.set(message.data.id, message.data);
        bridge.player(message.data);
        renderPlayers();
      } else if (message.type === "start") {
        gameStarted = true;
        setStatus("The host started co-op.");
        applyLobby(message.data);
      } else if (message.type === "state") {
        snapshot = message.data;
        bridge.applySnapshot(snapshot);
      } else if (message.type === "reject") {
        setStatus(message.data.reason || "The host rejected the connection.");
        setTimeout(leaveRoom, 150);
      } else if (message.type === "host-left") {
        setStatus("The host left the room.");
      }
    });
    connection.on("close", () => {
      if (roomInfo) setStatus("Connection to the host was lost.");
    });
    connection.on("error", (error) => setStatus(errorMessage(error)));
  }

  function setupPeer(currentPeer) {
    currentPeer.on("error", (error) => setStatus(errorMessage(error)));
    currentPeer.on("disconnected", () => {
      if (roomInfo) setStatus("PeerJS signaling disconnected. Reconnecting…");
    });
  }

  async function createRoom() {
    if (busy) return;
    busy = true;
    setStatus("Connecting to PeerJS…");
    try {
      if (typeof window.Peer !== "function") throw new Error("PeerJS did not load. Refresh the page and try again.");
      peer = new window.Peer(hostPeerId(makeRoomCode()));
      setupPeer(peer);
      peer.on("connection", attachHostConnection);
      const id = await waitForPeerOpen(peer);
      const name = cleanName(nameInput.value);
      roomInfo = { room: id.slice(hostPrefix.length).toUpperCase(), playerId: id, hostId: id };
      players = new Map([[id, { id, name, online: true, ready: false }]]);
      gameStarted = false;
      bridge.setOnline({ ...roomInfo, started: false, players: [...players.values()] });
      share.hidden = false;
      roomLabel.textContent = roomInfo.room;
      setStatus("Room ready. Share the code; everyone must click Ready.");
      broadcastLobby();
    } catch (error) {
      setStatus(errorMessage(error));
      peer?.destroy();
      peer = null;
    } finally {
      busy = false;
    }
  }

  async function joinRoom() {
    if (busy) return;
    const code = codeInput.value.trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) {
      setStatus("Enter the 6-character room code.");
      return;
    }
    busy = true;
    setStatus("Connecting to PeerJS…");
    try {
      if (typeof window.Peer !== "function") throw new Error("PeerJS did not load. Refresh the page and try again.");
      peer = new window.Peer();
      setupPeer(peer);
      const id = await waitForPeerOpen(peer);
      roomInfo = { room: code, playerId: id, hostId: hostPeerId(code) };
      bridge.sendAttack((state) => send(hostConnection, "attack", state));
      hostConnection = peer.connect(hostPeerId(code), { reliable: true });
      attachGuestConnection(hostConnection);
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out joining the room.")), 15000);
        hostConnection.on("open", resolve);
        hostConnection.on("error", (error) => reject(new Error(errorMessage(error))));
        hostConnection.on("close", () => reject(new Error("The room connection closed.")));
        hostConnection.once("open", () => clearTimeout(timer));
      });
    } catch (error) {
      setStatus(errorMessage(error));
      peer?.destroy();
      peer = null;
      hostConnection = null;
      roomInfo = null;
      bridge.setOnline(null);
    } finally {
      busy = false;
    }
  }

  function leaveRoom() {
    if (bridge.isHost) sendToRoom("host-left");
    else send(hostConnection, "leave");
    for (const connection of connections.values()) connection.close();
    connections.clear();
    hostConnection?.close();
    peer?.destroy();
    peer = null;
    hostConnection = null;
    roomInfo = null;
    players.clear();
    gameStarted = false;
    snapshot = null;
    bridge.setOnline(null);
    share.hidden = true;
    renderPlayers();
    play.textContent = "Play";
    play.disabled = false;
    window.katanaCanStart = true;
    setStatus("Create a room or join a friend. Up to 4 players.");
  }

  document.getElementById("createRoom").addEventListener("click", createRoom);
  document.getElementById("joinRoom").addEventListener("click", joinRoom);
  readyButton.addEventListener("click", () => {
    if (!roomInfo || gameStarted) return;
    const player = players.get(roomInfo.playerId);
    if (!player) return;
    player.ready = !player.ready;
    if (bridge.isHost) broadcastLobby();
    else {
      send(hostConnection, "ready", { ready: player.ready });
      renderPlayers();
    }
    setStatus(player.ready ? "You're ready. Waiting for everyone else." : "You're not ready yet.");
  });
  codeInput.addEventListener("input", () => {
    codeInput.value = codeInput.value.replace(/[^a-z0-9]/gi, "").toUpperCase().slice(0, 6);
  });
  document.getElementById("copyRoom").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(roomInfo.room);
      setStatus("Room code copied.");
    } catch {
      setStatus(`Share room code ${roomInfo.room} with your friends.`);
    }
  });
  document.getElementById("leaveRoom").addEventListener("click", leaveRoom);
  play.addEventListener("click", () => {
    if (!roomInfo || gameStarted || !bridge.isHost) return;
    if (!allReady()) {
      setStatus("Everyone must be online and ready before starting.");
      return;
    }
    gameStarted = true;
    window.katanaGameRunning = true;
    applyLobby(roomLobby());
    sendToRoom("start", roomLobby());
    sendToRoom("lobby", roomLobby());
    setStatus("Co-op game in progress.");
  });
  document.addEventListener("keydown", (event) => {
    if (event.code === "Enter" && codeInput === document.activeElement && !roomInfo) {
      event.preventDefault();
      document.getElementById("joinRoom").click();
    }
  });

  renderPlayers();

  setInterval(() => {
    if (!roomInfo || !gameStarted) return;
    if (bridge.isHost) {
      const state = bridge.playerState();
      players.set(roomInfo.playerId, { ...players.get(roomInfo.playerId), ...state, online: true });
      sendToRoom("player", players.get(roomInfo.playerId));
      snapshot = bridge.snapshot();
      sendToRoom("state", snapshot);
    } else if (hostConnection?.open) {
      send(hostConnection, "player", bridge.playerState());
    }
  }, 120);
})();
