(() => {
  const menu = document.getElementById("menu");
  const play = document.getElementById("play");
  const bridge = window.katanaBridge;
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
  let roomInfo = null;
  let eventSource = null;
  let players = [];
  let gameStarted = false;
  let busy = false;
  let syncing = false;

  function setStatus(message) {
    status.textContent = message;
  }

  function request(path, body) {
    return fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    }).then(async (response) => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Request failed");
      return data;
    });
  }

  function renderPlayers() {
    playersEl.replaceChildren();
    roster.replaceChildren();
    for (const player of players) {
      const chip = document.createElement("span");
      chip.className = "room-player";
      chip.textContent = `${player.name}${player.id === roomInfo?.hostId ? " · host" : ""}${player.online === false ? " · reconnecting" : player.ready ? " · ready" : " · not ready"}`;
      playersEl.append(chip);
      if (gameStarted) {
        const label = document.createElement("span");
        label.textContent = `${player.id === roomInfo?.hostId ? "★ " : ""}${player.name}`;
        roster.append(label);
      }
    }
    const localPlayer = players.find((player) => player.id === roomInfo?.playerId);
    const allReady = players.length > 0 && players.every((player) => player.online && player.ready);
    readyButton.textContent = localPlayer?.ready ? "Not Ready" : "Ready";
    readyButton.disabled = gameStarted || !roomInfo;
    play.disabled = !!roomInfo && (!bridge.isHost || !gameStarted && !allReady);
    window.katanaCanStart = !roomInfo || gameStarted || (bridge.isHost && allReady);
    if (roomInfo) {
      play.textContent = bridge.isHost
        ? gameStarted ? "Resume / Play" : allReady ? "Start Co-op" : "Waiting for everyone"
        : gameStarted ? "Waiting for host" : "Ready up to join";
    }
  }

  function applyLobby(data) {
    if (!roomInfo) return;
    roomInfo.hostId = data.hostId;
    players = data.players || [];
    gameStarted = !!data.started;
    bridge.setLobby(data);
    roomLabel.textContent = roomInfo.room;
    share.hidden = false;
    renderPlayers();
    if (gameStarted && !bridge.isHost && !window.katanaGameRunning) {
      window.katanaGameRunning = true;
      bridge.startGame();
      setTimeout(() => {
        if (roomInfo?.snapshot) bridge.applySnapshot(roomInfo.snapshot);
      }, 50);
    }
  }

  async function syncRoom() {
    if (!roomInfo || syncing) return;
    syncing = true;
    try {
      const response = await fetch(
        `/api/rooms/${roomInfo.room}/status?player=${encodeURIComponent(roomInfo.playerId)}`,
        { cache: "no-store" }
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Room sync failed");
      const wasStarted = gameStarted;
      roomInfo.snapshot = data.snapshot;
      applyLobby(data);
      if (!wasStarted && data.started) setStatus("The host started co-op.");
      if (data.snapshot && !bridge.isHost) bridge.applySnapshot(data.snapshot);
    } catch (error) {
      setStatus(error.message);
    } finally {
      syncing = false;
    }
  }

  function openRoom(result, name) {
    roomInfo = result;
    gameStarted = !!result.started;
    bridge.setOnline({ ...result, players: [] });
    bridge.sendAttack((state) => {
      request(`/api/rooms/${roomInfo.room}/event`, { playerId: roomInfo.playerId, type: "attack", data: state })
        .catch((error) => setStatus(error.message));
    });
    share.hidden = false;
    roomLabel.textContent = result.room;
    setStatus(bridge.isHost ? "Room ready. Share the code, then press Start Co-op." : "Connected. Waiting for the host to start.");
    eventSource?.close();
    eventSource = new EventSource(`/api/rooms/${result.room}/events?player=${encodeURIComponent(result.playerId)}`);
    eventSource.onmessage = (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.type === "hello") {
        roomInfo.snapshot = message.data.snapshot;
        applyLobby(message.data);
        if (roomInfo.snapshot && !bridge.isHost) bridge.applySnapshot(roomInfo.snapshot);
      } else if (message.type === "lobby") {
        applyLobby(message.data);
      } else if (message.type === "player") {
        bridge.player(message.data);
        const known = players.findIndex((player) => player.id === message.data.id);
        if (known < 0) players.push(message.data);
        else players[known] = { ...players[known], ...message.data };
        renderPlayers();
      } else if (message.type === "state") {
        roomInfo.snapshot = message.data;
        if (gameStarted) {
          setStatus(message.data.hp <= 0 ? "Your team was defeated." :
            message.data.running ? "Co-op game in progress." : "The host paused co-op.");
        }
        bridge.applySnapshot(message.data);
      } else if (message.type === "attack") {
        bridge.remoteAttack(message.data);
      } else if (message.type === "start") {
        gameStarted = true;
        setStatus("The host started co-op.");
        applyLobby({ hostId: message.data.hostId, started: true, players });
      }
    };
    eventSource.onerror = () => setStatus("Connection interrupted; reconnecting…");
    renderPlayers();
  }

  async function connect(action) {
    if (busy) return;
    busy = true;
    const buttons = [document.getElementById("createRoom"), document.getElementById("joinRoom")];
    buttons.forEach((button) => { button.disabled = true; });
    setStatus("Connecting…");
    try {
      const name = nameInput.value.trim().slice(0, 18) || "Slayer";
      const result = action === "create"
        ? await request("/api/rooms", { name })
        : await request(`/api/rooms/${encodeURIComponent(codeInput.value.trim().toUpperCase())}/join`, { name });
      openRoom(result, name);
    } catch (error) {
      setStatus(error.message);
    } finally {
      busy = false;
      buttons.forEach((button) => { button.disabled = false; });
    }
  }

  document.getElementById("createRoom").addEventListener("click", () => connect("create"));
  document.getElementById("joinRoom").addEventListener("click", () => connect("join"));
  readyButton.addEventListener("click", async () => {
    if (!roomInfo || gameStarted || readyButton.disabled) return;
    const localPlayer = players.find((player) => player.id === roomInfo.playerId);
    readyButton.disabled = true;
    try {
      const result = await request(`/api/rooms/${roomInfo.room}/ready`, {
        playerId: roomInfo.playerId,
        ready: !localPlayer?.ready
      });
      setStatus(result.ready ? "You're ready. Waiting for everyone else." : "You're not ready yet.");
      await syncRoom();
    } catch (error) {
      setStatus(error.message);
    } finally {
      renderPlayers();
    }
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
  document.getElementById("leaveRoom").addEventListener("click", async () => {
    if (!roomInfo) return;
    const oldRoom = roomInfo;
    eventSource?.close();
    eventSource = null;
    roomInfo = null;
    gameStarted = false;
    bridge.setOnline(null);
    try {
      await request(`/api/rooms/${oldRoom.room}/leave`, { playerId: oldRoom.playerId });
    } catch {
      // The room may already have expired.
    }
    share.hidden = true;
    players = [];
    renderPlayers();
    play.textContent = "Play";
    setStatus("Create a room or join a friend. Up to 4 players.");
  });

  play.addEventListener("click", () => {
    if (!roomInfo) return;
    if (bridge.isHost && !gameStarted) {
      if (!players.length || !players.every((player) => player.online && player.ready)) {
        setStatus("Everyone must be online and ready before starting.");
        return;
      }
      gameStarted = true;
      request(`/api/rooms/${roomInfo.room}/start`, { playerId: roomInfo.playerId })
        .then(() => setStatus("Co-op game in progress."))
        .catch((error) => setStatus(error.message));
    }
    if (gameStarted) window.katanaGameRunning = true;
  });

  document.addEventListener("keydown", (event) => {
    if (event.code === "Enter" && codeInput === document.activeElement && !roomInfo) {
      event.preventDefault();
      document.getElementById("joinRoom").click();
    }
  });

  setInterval(() => {
    if (!roomInfo || !bridge.localId || !gameStarted) return;
    const player = bridge.playerState();
    request(`/api/rooms/${roomInfo.room}/event`, {
      playerId: roomInfo.playerId,
      type: "player",
      data: player
    }).catch((error) => setStatus(error.message));
    if (bridge.isHost && gameStarted) {
      request(`/api/rooms/${roomInfo.room}/event`, {
        playerId: roomInfo.playerId,
        type: "state",
        data: bridge.snapshot()
      }).catch((error) => setStatus(error.message));
    }
  }, 120);
  setInterval(syncRoom, 300);
})();
