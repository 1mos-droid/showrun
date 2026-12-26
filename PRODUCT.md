# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

Showrun is an Electron desktop app (Linux, Windows, macOS) whose interface is a React renderer, so web design guidance applies. It has two kinds of windows: the editor and library window, and the floating recording bar (HUD).

## Users

- **Developers who ship desktop apps** and whose README demo goes out of date with every release. They come first when needs differ.
- **Developers working with AI agents** who let Claude Code or another MCP client drive the desktop to record a demo of their app or tool.
- **Makers recording by hand**: founders, developer-relations and product people who record a flow themselves and polish it in the editor.
- **Teams sharing walkthroughs** who record a flow and pass the video on to teammates or customers.
- **People showing an app live** to a client, in a call, an interview or a stream.

## Product Purpose

Showrun records polished demo videos of the desktop. A person or an AI agent performs the demo; Showrun captures it and adds automatic zooms, cursor effects, backgrounds, webcam overlays, captions and annotations, then exports a video, GIFs or a written guide. When the app changes, Showrun performs the same demo again and keeps the edits. Success is a demo that looks edited without the user editing it, and that stays true to the app.

## Positioning

A demo you can shoot again. Other recorders make a video that is edited once. Showrun keeps the steps of a demo and what each one was on, plays them in the new version of the app, and moves every zoom, cut, note and blur to the same step.

Agent-driven recording. A local MCP server lets an agent take screenshots, move the cursor, click, drag, scroll, type and start or stop recordings. The agent's input is captured like a person's, so its clicks get the same click effects and auto-zoom. A recorder without that control loop cannot make the same claim.

## Operating Context

- The agent connects through the local MCP server (off unless desktop control is switched on or `SHOWRUN_AGENT_CONTROL` is set, loopback only, token required); `agent-control.json` in the user data folder holds the connection details.
- Agent control works on Windows, macOS and Linux (X11, Hyprland, and GNOME, KDE and other Wayland desktops through the RemoteDesktop portal). On Wayland the person picks what to share in the system's dialog; on Hyprland Showrun can install its own picker so an agent-chosen screen needs no manual confirmation.
- On Linux an agent can open a hidden screen and work there while the person goes on with their own work. The finished recording opens in the Showrun they see. The agent opens it, not Showrun, and it is never the default.
- Live mode shows one window in a call or a stream, with the look, while a person uses it. It has its own window, "Showrun Live", which people share. That window never shows a button, because everyone sees it. The recording bar has the buttons. On Linux it can also feed a virtual camera.
- Recording happens from the floating recording bar; editing, the project library and settings happen in the editor window.
- Released builds have no online service: no sign-in, no share links, nothing uploaded. Someone who runs their own service can build the app with it.

## Capabilities and Constraints

- Every take that Showrun could follow has steps (`<video>.steps.json`). Shooting again always makes a new project and never changes the old one. What people type themselves is never saved, private text is asked for each time.
- What happens while live mode is on hold is never shown and never saved. Agents can't touch the person's screen while they are live. A live take has no sound. ([docs/live-mode.md](docs/live-mode.md))
- A demo can live in an app's repository as a script (`docs/demo-scripts.md`). A script can only click, type and wait.
- Licensed AGPL-3.0. Source must stay published and the OpenScreen and Recordly notices kept.
- Independent fork of Recordly, not affiliated with it. The Recordly name, logo and icon must not be used for Showrun (per Recordly's TRADEMARKS.md).
- Some internal identifiers still carry Recordly names (the `recordly://` scheme, the `.recordly` project extension, internal class names); these are not user-facing branding.
- Showrun is free for everyone, also at work. Paid extras may come later, so never promise that everything stays free. The checkout inherited from Recordly stays in the code, switched off (`src/shared/paidPlans.ts`).

## Brand Commitments

- Name: Showrun.
- Logo: a play button inside four viewfinder corner brackets, in blue (`branding/source-assets/showrun-icon.svg`). The brackets also appear in the interface on anything that records.
- The previous pink/orange branding is retired; the owner explicitly rejected pink accents and a warm, brownish dark theme.

## Evidence on Hand

- `public/auth/showrun-demo.mp4`, `showrun-banner-{light,dark}.png` and `showrun-demo.jpg` are rendered illustrations of an agent cursor in a mock window, not recordings of real use.
- `demos/showrun.mp4` and `demos/showrun.gif` are a real recording of Showrun, made by Showrun from `demos/showrun.yaml`. Only waiting time is cut or sped up. The app in it, Taskbook, is this repository's own test app.
- No customers, testimonials, usage numbers or press exist yet. Do not fabricate them.

## Product Principles

1. The agent and the person are equal operators: anything a person can do while recording, an agent should be able to do through the MCP server, and the result should look the same.
2. Polish by default: a raw take should already look presentable without manual editing.
3. Local and safe first: agent control stays off unless enabled, local-only and token-protected, and never acts on screens the user didn't choose.
4. Linux and Wayland are first-class, not an afterthought.
