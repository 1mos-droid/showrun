# Demos

Showrun records its own demos. In each one, one Showrun is at work and a second one films it.

**The tour** shows the way from Record to a finished video:

![Showrun records an app, adds the zooms and exports the video](./tour.gif)

**Shoot again** shows how an old demo is made again in a new version of its app:

![Showrun shoots a demo again in a new version of its app](./showrun.gif)

Both films are cut like any other demo: waiting is left out, and the export in the tour runs 16 times as fast.

| File | What it is |
| --- | --- |
| `tour.yaml`, `showrun.yaml` | The scripts of the two films. |
| `tour.showrun`, `tour-take/`, `showrun.showrun`, `showrun-take/` | Their look: the zooms, cuts and captions, on the take they were made for. Open a `.showrun` file in Showrun to change them. |
| `stage.sh` | Sets the stage: a wallpaper, a small app, and a Showrun. |
| `taskbook.yaml`, `taskbook.showrun`, `taskbook-take/` | The old demo in the second film. It is also a small example of a [demo script](../docs/demo-scripts.md) to start from. |

## Shoot it again

It needs Linux, about ten minutes for each film, and nothing of your screen: it all happens on a hidden one.

```sh
sudo apt install xvfb openbox xdotool picom hsetroot
npm ci
npx vite build && npm run normalize:electron-main-cjs
demos/shoot.sh tour
demos/shoot.sh showrun
```

Each one makes its `.mp4` and its `.gif` here. When a button in Showrun has a new name, the script stops and leaves a picture of what it saw: correct the name in the script and start it again.

On GitHub, the workflow **Showrun's own demos** does the same for every release, and whenever someone starts it. Its files are at the bottom of the finished run.

The app in the films is the one that the control tests use, in `tests/desktop-control/app`.
