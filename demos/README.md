# Demos

Showrun records its own demo. In it, one Showrun shoots an old demo again in a new version of an app, and a second Showrun films that.

![Showrun shoots a demo again in a new version of its app](./showrun.gif)

| File | What it is |
| --- | --- |
| `showrun.yaml` | The script of the film above. |
| `showrun.showrun`, `showrun-take/` | Its look: the zooms, cuts and captions, and the last take. Open the first one in Showrun to change them. |
| `stage.sh` | Sets the stage: a wallpaper, the new version of a small app, and a Showrun with the old demo open. |
| `taskbook.yaml`, `taskbook.showrun`, `taskbook-take/` | The old demo. It is also a small example of a [demo script](../docs/demo-scripts.md) to start from. |

## Shoot it again

It needs Linux, about ten minutes, and nothing of your screen: it all happens on a hidden one.

```sh
sudo apt install xvfb openbox xdotool picom hsetroot
npm ci
npx vite build && npm run normalize:electron-main-cjs
demos/shoot.sh
```

That makes `showrun.mp4` and `showrun.gif` here. When a button in Showrun has a new name, the script stops and leaves a picture of what it saw: correct the name in `showrun.yaml` and start it again.

On GitHub, the workflow **Showrun's own demo** does the same for every release, and whenever someone starts it. Its files are at the bottom of the finished run.

The app in the demo is the one that the control tests use, in `tests/desktop-control/app`.
