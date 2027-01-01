# Katana vs Giants

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/serhatemincakar55-spec/katana-vs-giants)

Run the game and its room-code multiplayer server with Node.js 18 or newer:

```sh
npm start
```

Open `http://localhost:3000`. To publish the game, use the Render button above,
sign in to Render, and connect your GitHub account when prompted. Render builds
the included `render.yaml` Blueprint and assigns the service a public HTTPS URL.
Share that URL with players; all players must use the same service. Render's free
service may take a short time to wake up after inactivity.

The game supports up to four players per room. Everyone joins the same arena:
the host owns the shared waves and monsters, and players see each other in that
map. Co-op monsters have 4x health and deal 4x damage. Pinch and browser gesture
zoom are disabled while playing on touch devices.

To start co-op, every player (including the host) joins and clicks **Ready**.
The host can start the shared arena once everyone is online and ready.

Controls: WASD to move, mouse to look, click to slash, Space to jump, and Shift
to sprint. On touch screens, use the on-screen joystick and buttons.
