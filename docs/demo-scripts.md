# Demo scripts

A demo script says in plain words what happens in a demo. Keep it beside your app's code, and `showrun shoot` makes the video again whenever the app changes.

```yaml
# docs/demo.yaml
record:
  window: Taskbook
  size: 960x640

look: demo.showrun

steps:
  - chapter: Create a project
  - click: New project
    note: Every project begins here
  - type: Website
  - click: Create

outputs:
  - demo.mp4
  - chapters/*.gif
  - guide/
```

## Get one

- **From the editor.** Open a recording, choose **Steps**, then **Demo script** > **Save…**.
- **From an agent.** `save_as_script` does the same.
- **By hand.** Only `steps` and `record` are needed. Without a `look`, Showrun uses its own background and zooms, and cuts out waiting time.

Saving writes three things, and all three belong into your repository:

| File | What it is |
| --- | --- |
| `demo.yaml` | What happens. Change it by hand whenever you like. |
| `demo.showrun` | The edits: zooms, cuts, background, captions, music. Open it in Showrun to change them. |
| `demo-take/` | A small copy of the recording that these edits were made for. Showrun compares it with the new one, so each edit stays on its step. |

They hold no paths of your computer, no webcam, and no text that was typed as private. Everything else that was typed is in the script, and the recording shows what was on the screen. Look at both before you publish them.

## Shoot it

```sh
showrun shoot docs/demo.yaml            # record it and make its files
showrun shoot docs/demo.yaml --check    # only play it, to see whether it still works
showrun shoot docs/demo.yaml out.gif    # make something else than the script says
showrun render "My demo.showrun" demo.mp4 --size 720p
showrun guide "My demo.showrun" guide/
showrun "My demo.showrun"               # open it in the editor
showrun help
```

`showrun` stands for the program itself:

| System | Program |
| --- | --- |
| Linux | `./Showrun-linux-x64.AppImage` |
| macOS | `/Applications/Showrun.app/Contents/MacOS/Showrun` |
| Windows | `Showrun.exe` in its folder. Add `\| more` to see what it says, because Windows doesn't wait for apps with a window. |

Have your app open where the demo starts. If it isn't there yet, Showrun waits for it for a minute. While it plays, the mouse and the keyboard belong to the demo.

When a button is gone, Showrun waits half a minute, ends with an error, and saves a picture of the screen next to the script (`demo-problem.png`).

**Shoot only scripts that you trust.** A script can click, type and wait. It never starts a program by itself, but it can type into any window that is open.

## The parts

### `record`

| Example | Records |
| --- | --- |
| `window: Taskbook` | The window with this title. `app: taskbook` helps when the title changes, and `size: 960x640` makes it this large first. |
| `screen: DP-1` | This screen. `area: 1280x720 at 100,80` records only a part of it. |
| `web: https://example.com` | A public web page, in a browser of its own that nobody sees. For a page on your computer or behind a login, open it in your browser and record that `window`. |
| `web: https://example.com` with `phone: rounded-notch` | The same page on a phone: its screen size, its safe areas, a phone's browser name and touch. The video is the phone's screen in its own pixels. |

`record: screen` takes the whole main screen.

### `steps`

| Step | Does |
| --- | --- |
| `chapter: Create a project` | Starts a chapter. The guide, the GIFs and the list of chapters use it. |
| `click: New project` | Clicks what has this label. There are also `double click`, `right click` and `middle click`. |
| `point at: Settings` | Moves the pointer there. |
| `drag: Budget` with `to: 60% 40%` | Drags something to a place. |
| `scroll: down 5` | Turns the wheel. `over: Projects` says where. |
| `type: Website` | Types text. |
| `type private: password` | Types what the variable `SHOWRUN_TEXT_PASSWORD` holds. |
| `press: Ctrl+S` | Presses keys. |
| `wait: 1.5s` | Waits. Showrun already waits by itself until the screen is ready. |
| `switch to: Notes` | Brings a window to the front. |

With `web` there are also `open: /pricing` for another page of the same site, `choose: Blue` for a list, and `element: "#color"` for something without a label. It has no keys, no private text and only simple clicks.

#### Phones

Showrun has four phones of its own. Write the id, or the name in the second column.

| `phone` | Name | Screen | Looks like |
| --- | --- | --- | --- |
| `compact-punch-hole` | Compact, punch hole | 360 × 800 | Android |
| `large-punch-hole` | Large, punch hole | 412 × 915 | Android |
| `rounded-notch` | Rounded, notch | 390 × 844 | iOS |
| `rounded-large-pill` | Rounded large, pill cutout | 430 × 932 | iOS |

On a phone, `tap` does what `click` does, `drag` moves a finger that stays down, and `scroll` swipes the page and stops where it says. The page sees a touch screen, so it shows what it shows on a phone. It still runs in Showrun's own browser engine, so a page that only Safari draws in its own way can look a little different.

```yaml
record:
  web: https://example.com/shop
  phone: rounded-notch
steps:
  - tap: Products
  - scroll: down 600
  - tap: Kente scarf
```

Any step can have a `note`, which becomes a sentence in the guide. `near: Budget` chooses between several buttons with the same label. `at: 25% 50%` is a place in the picture, for things that have no label.

### `outputs`

| File | Makes |
| --- | --- |
| `demo.mp4` | A video. `size` is `720p`, `1080p`, `1440p`, `4k` or `source`, and `fps` is `24`, `30` or `60`. |
| `demo.gif` | A GIF. `size` is `small`, `medium`, `large` or `original`, and `fps` is `15`, `20`, `25` or `30`. |
| `chapters/*.gif` | One GIF for every chapter. |
| `guide/` | A written guide with pictures, as Markdown and as a web page. |

Write options below the file:

```yaml
outputs:
  - file: demo.mp4
    size: 720p
```

GitHub shows pictures up to 10 MB in a README. If a GIF is larger, use `size: small`, make it shorter or use a video.

## On GitHub

The action plays a script on a hidden screen, on GitHub's own Linux computers. You can commit the result, or attach it to a release.

```yaml
name: Demo
on:
  release:
    types: [published]
  workflow_dispatch:

jobs:
  demo:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci && npm run build
      - uses: 1mos-droid/showrun/.github/actions/shoot@main
        with:
          script: docs/demo.yaml
          start: npm start
        env:
          SHOWRUN_TEXT_PASSWORD: ${{ secrets.DEMO_PASSWORD }}
      - uses: actions/upload-artifact@v4
        if: ${{ !cancelled() }}
        with:
          name: demo
          path: docs/demo*
```

| Input | What it is |
| --- | --- |
| `script` | The script. |
| `start` | The command that starts your app. It ends with the demo. |
| `screen` | The size of the hidden screen. Default `1600x1000`. |
| `version` | A Showrun release, like `v2.0.0`. Default: the latest. |
| `showrun` | A Showrun program that is already there, instead of a download. |
| `working-directory` | Where the script and the command run. |

GitHub's computers have no graphics card, so expect about ten seconds of work for each second of video. Electron apps need `--no-sandbox` there: `start: npx electron . --no-sandbox`.
