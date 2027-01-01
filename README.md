<h1 align="center">
  <img width="128" alt="" src="./public/app-icons/showrun-512.png" /><br>
  Showrun
</h1>

<p align="center">
  <a href="./LICENSE.md"><img src="https://img.shields.io/badge/source-AGPLv3-3967df?style=for-the-badge" alt="Source code licensed under GNU AGPLv3" /></a>
</p>

Showrun records polished demo videos of your desktop, and can perform them again. When your app changes, press **Shoot again**: Showrun plays the same steps in the new version and gives you the same video with the same zooms, cuts and notes.

<p align="center">
  <a href="./demos/tour.mp4"><img src="./demos/tour.gif" alt="Someone picks a window, presses Record, creates a project in the app and presses Stop. Showrun's editor opens with two zooms already in place. They choose another background, play the video, which zooms in where they clicked, and export it." /></a><br>
  <sub>Showrun recorded this itself, from <a href="./demos/tour.yaml">a short script</a>. <a href="./demos/README.md">How it was made</a></sub>
</p>

You can record a demo yourself, or let an AI agent run the show: the agent sees the screen, glides the cursor, clicks and types, and Showrun records it all with automatic zooms, cursor effects, backgrounds and annotations.

Showrun is an independent fork of [Recordly](https://github.com/webadderallorg/Recordly), which itself began as a fork of [OpenScreen](https://github.com/siddharthvaddem/openscreen). It is not affiliated with or endorsed by Recordly.

Showrun is free to use, also at work.

## Features

- **Shoot again.** Showrun knows what each click was on. It finds those buttons in the new version of your app, even after they moved, and moves your edits along.
- **Steps.** A recording comes with a list of what happened. Change it, add to it, or put it in another order for the next take.
- **One take, several results.** A video, a GIF for each chapter, and a written guide with a picture for every step.
- **Demo scripts.** `showrun shoot demo.yaml` makes the video from the command line, or on GitHub for every release.
- **Launch films.** `showrun film` turns demos into a short product film: large words, close looks at single buttons, and music on the beat. [Launch films](./docs/launch-films.md) says how.
- **Agent control.** A local MCP server lets agents such as Claude Code take screenshots, move the cursor, click, drag, scroll, type, press shortcuts and start or stop recordings. Agent clicks are captured like real ones, so they get click effects and auto-zoom.
- **Live mode.** Show a window in a call or a stream with Showrun's background, rounded corners and zooms, while you use it.
- **Automatic zooms** that follow clicks and typing.
- **Smooth cursor** rendering, click effects and cursor styles.
- **Webcam overlays, backgrounds and frames.**
- **Annotations, captions and trimming** in the built-in editor.
- **Exports** to MP4 and GIF.

## Shoot a demo again

Your app has changed, and the demo is out of date. One click on **Shoot again** plays the same steps in the new version:

<p align="center">
  <a href="./demos/showrun.mp4"><img src="./demos/showrun.gif" alt="A demo of an app is out of date. One click on Shoot again plays its steps in the new version of the app. A button has a new name, so Showrun asks. The new video has the same zooms and text." /></a>
</p>

Or keep the steps in a file beside your code and run `showrun shoot demo.yaml`. [Demo scripts](./docs/demo-scripts.md) says how.

## Show it live

Press **Go live** in Home, choose a window, and share the window "Showrun Live" in your call or in OBS. People see your app with Showrun's look while you use it. A click zooms in, `Ctrl+Alt+P` holds the picture, and blur boxes hide what is private. After Stop, the take opens in the editor.

On Linux, calls and OBS can also take it as a camera. [Live mode](./docs/live-mode.md) says how, and what works on which desktop.

## Let an agent record a demo

Agent control works on Windows, macOS and Linux (X11, Hyprland, GNOME, KDE and other Wayland desktops with the RemoteDesktop portal).

| Desktop | What it uses | What to install |
| --- | --- | --- |
| Windows | Windows' own input (`SendInput`) | Nothing |
| macOS | macOS's own events | Nothing. macOS asks once for Accessibility permission (System Settings > Privacy & Security > Accessibility). |
| Linux on X11 | `xdotool` | `xdotool` |
| Linux on Hyprland | Hyprland, `ydotool` (with `ydotoold` running), `wtype`, `grim` | Those four |
| GNOME, KDE and other Wayland desktops | The system's RemoteDesktop and Screenshot portals, through Showrun's portal helper | Nothing. The desktop asks once to allow remote control. |

What was tested in December 2026, with a real app and Showrun's own test (`tests/desktop-control`):

| Desktop | Mouse, keyboard, windows and screenshots | Shoot a demo again |
| --- | --- | --- |
| Windows Server 2025 | Works | Works |
| macOS 26 on Apple silicon | Works | Works |
| Linux on X11 | Works | Works |
| Hyprland, GNOME, KDE and other Wayland desktops | Not part of this test | Not part of this test |

Agents can also read the text on screen and click a button by its label. English works without installing anything. For another language, install Tesseract with that language's data and set `SHOWRUN_OCR_LANG`, for example to `deu` for German.

1. Turn on **Desktop control** in Connect agents. Agents you connect there get the desktop tools straight away. You can also start Showrun with `SHOWRUN_AGENT_CONTROL=1`, which keeps it on.
2. Showrun writes its address and access token to `agent-control.json` in its user data folder (`~/.config/Showrun-dev/` in development). That file contains a ready-made `claude mcp add …` command for Claude Code.
3. Ask the agent to record a demo. The agent asks you which screen or window to record, then Showrun starts recording it. On Windows, macOS and X11, Showrun selects it itself, with no picker. On GNOME, KDE and other Wayland desktops, you pick it in the system's sharing dialog.
4. On Hyprland, to skip its screen-share picker, let the agent run `set_up_screen_picker` once (it asks first). It adds this to `~/.config/hypr/xdph.conf`, keeping a backup (the path is your own, and `Showrun-dev` in development):

   ```
   screencopy {
       custom_picker_binary = /home/YOU/.config/Showrun/bin/showrun-share-picker
   }
   ```

   Then restart the portal with `systemctl --user restart xdg-desktop-portal-hyprland`. Showrun's picker answers only for a screen an agent chose in the last 45 seconds; every other screen share still shows the normal picker.

The server is off unless the switch or the variable turns it on, listens only on this computer, refuses requests from web pages and requires the token.

### The step log

While an agent records, Showrun logs each action it takes with its time and place in the video, next to the recording as `<video>.steps.json`. Agents can add a `note` to an action, and `start_step` begins a named chapter. `recording_steps` reads the log back.

Typed text is part of the log. For passwords and other private text, agents pass `secret: true` and only the fact that something was typed is saved.

The log is also what the rest builds on. Agents can read and change the steps in the editor (`read_steps`, `edit_steps`), cut out waiting time, make captions from the notes, export a guide or a GIF for each chapter, shoot the demo again (`shoot_again`) and save it as a script (`save_as_script`).

### A screen of its own (Linux)

An agent can work on a hidden screen, so you keep your mouse, keyboard and windows while it records, and none of your notifications get into the video. Ask for it, for example: "Record a demo of my app on a hidden screen."

The agent calls `open_hidden_screen`, starts your app there itself with the settings Showrun gives it, and records as usual. Each finished recording opens in the Showrun you see, and `shoot_again` works there too. `close_hidden_screen` ends it, and so does half an hour without use. If the hidden screen ends by itself, the tools stop working until the agent opens a new one or closes it, so nothing is clicked on your own screen by surprise.

- It needs `Xvfb` and a small window manager: `sudo apt install xvfb openbox xdotool`, or the same programs from your distribution. Your own desktop can be X11 or Wayland.
- Sound isn't recorded there, because it would be your computer's sound.
- An app that is already open may put its new window on your screen instead. Start it with a profile of its own.

### A phone of its own

An agent can show your site on one of Showrun's built-in phones, with no emulator and no phone of yours, and use it the way it uses your desktop. Ask for it, for example: "Record a demo of my site on an iPhone-style phone."

The agent calls `open_phone` with the page and one of the four phones. From then on screenshots show the phone, a click is a tap, a right click a long press, a drag keeps the finger down, and scrolling swipes the page. It records the phone with `start_recording` and `screen "phone"`, and the finished take opens in your editor. `close_phone` ends it, and so does half an hour without use.

- The page gets the phone's screen size, safe areas, mobile browser and touch, and the video has the phone's own pixels, such as 1170×2532.
- Like `record_demo`, it opens public HTTPS pages only and can't sign in. Your own computer's pages and signed-in pages come later.
- You don't see the phone while the agent works, and you can go on with your own things.

### Free plans and local models

Free plans count requests, and local models are slower and less precise at clicking from screenshots. Showrun has a lighter connection for them at `/mcp/lite` (the `liteUrl` in `agent-control.json`). It offers fewer tools, chosen to save requests:

- `read_screen` lists the text on screen with the point to click each line. It sends no image, so models without image input can drive the desktop too.
- `click_text` clicks a button or menu item by its label, such as "Save", so the model never has to work out coordinates.
- `run_steps` runs up to 30 actions (clicks, typing, keys, waits, scrolling, focusing a window) in one request, and can send back the screen as text or a picture at the end.
- `screenshot` takes `size: "small"` or `"medium"` for compact JPEGs, which cost a fraction of a full-size PNG.

The full connection at `/mcp` has these tools too.

To use a local model in LM Studio (0.3.17 or later), load a model that supports tool use, open the Program tab, choose Install > Edit mcp.json and add Showrun with your token from `agent-control.json`:

```json
{
  "mcpServers": {
    "showrun": {
      "url": "http://127.0.0.1:47615/mcp/lite",
      "headers": { "Authorization": "Bearer YOUR_TOKEN" }
    }
  }
}
```

Any other app that connects to MCP servers over HTTP with a header works the same way. ChatGPT's free web app cannot reach a server on your computer.

## Shoot a demo again

1. Open the demo in the editor, and your app where the demo starts.
2. Press **Shoot again**. Showrun takes the mouse and the keyboard, and records the steps once more.
3. If something isn't there any more, Showrun stops and asks: look again, use another button, or leave the step out.
4. The new take opens as a new project, with a short list of what moved and what to check. The old one stays as it is.

It works with demos that agents recorded, with web demos, and with what you recorded by hand. Showrun never saves what you type yourself, so add that text under **Steps** once. Private text is asked for each time and never saved. A webcam can't be shot again.

This needs **Desktop control**, because Showrun moves your real mouse. It offers to turn that on. On some Wayland desktops Showrun can't see your own clicks, so what you record by hand has no steps there.

## Demos in your repository

**Steps** > **Demo script** > **Save…** writes a demo as files that belong beside your app's code. The script is plain text:

```yaml
record:
  window: Taskbook
look: demo.showrun
steps:
  - click: New project
  - type: Website
  - click: Create
```

`showrun shoot demo.yaml` then records it and makes its video, GIFs or guide. With the GitHub Action in this repository, that happens on a hidden screen for every release. [Demo scripts](./docs/demo-scripts.md) has the details.

## Develop

```sh
npm install
npm run dev
```

Tests: `npx vitest run`. Type check: `npx tsc --noEmit -p tsconfig.json`.

Brand assets live in `branding/`; `branding/scripts/render-icons.sh` and `branding/scripts/render-banner.py` regenerate the icons and onboarding media.

## License

Showrun is licensed under the [GNU AGPLv3](./LICENSE.md), and so are contributions to it; see [CONTRIBUTING.md](./CONTRIBUTING.md). Third-party components keep their own licenses; see [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
