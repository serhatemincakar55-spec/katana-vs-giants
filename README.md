# Katana vs Giants

The site is deployed to GitHub Pages by `.github/workflows/pages.yml` whenever
changes are pushed to `main`. The public game URL is:

https://serhatemincakar55-spec.github.io/katana-vs-giants/

For local development, run the included Node.js server:

```sh
npm start
```

Then open `http://localhost:3000`.

The game supports up to four players per room. Everyone joins the same arena:
the host owns the shared waves and monsters, and players see each other in that
map. Co-op monsters have 4x health and deal 4x damage. Pinch and browser gesture
zoom are disabled while playing on touch devices.

To start co-op, every player (including the host) joins and clicks **Ready**.
The host can start the shared arena once everyone is online and ready.
Room signaling uses PeerJS Cloud, and players exchange game state over direct
WebRTC data connections. Some school networks block peer-to-peer connections;
those networks may require an administrator-approved TURN relay.

Controls: WASD to move, mouse to look, click to slash, Space to jump, and Shift
to sprint. On touch screens, use the on-screen joystick and buttons.
