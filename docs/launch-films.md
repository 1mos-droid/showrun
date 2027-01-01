# Launch films

A launch film shows what is good about your app in 15 to 40 seconds. It isn't a demo with titles around it: words fill the screen, the camera glides over your app from close by, and single buttons rise out of it and are pressed on the beat of the music. Your recordings are where its pictures come from.

![Scenes of a launch film: large words, an app seen from close by at an angle, and buttons that rise out of it](./media/launch-film.jpg)

A film is a short text, so you and an agent can change the same file:

```yaml
# film.yaml, next to demo.showrun
demo: demo.showrun

scenes:
  - say: Your app changed.
  - say: Your demo *didn't*.
  - show: Export
    text: Shoot it *again*.
  - click: New project
    text: It finds the button
  - type: Website
    text: Types it
  - click: Create
    text: Clicks it
  - end: showrun
    line: Demos you can shoot again
    link: github.com/1mos-droid/showrun
    icon: icon.png
```

## Make one

```sh
showrun film demo.showrun film.yaml   # write a first version from a demo's steps and notes
showrun film film.yaml film.png       # look at every scene, in a few seconds
showrun film film.yaml film.mp4       # make the film
```

The draft takes its words from the notes of your demo. Change them: the draft knows what happened in the demo, not why anyone should care. `showrun` stands for the program itself, as in [demo scripts](./demo-scripts.md#shoot-it).

With an agent, turn on **Desktop control** in Connect agents and ask, for example: "Make a launch film of this demo." The agent uses `draft_film`, `film_pictures`, `make_film` and `film_status`. It works in the background and leaves your mouse alone.

`--size 720p`, `1080p`, `1440p` or `4k` and `--fps 24`, `30` or `60` change the video. A film is wide, 16:9.

## The parts

### Scenes

| Scene | Shows |
| --- | --- |
| `say: Your app changed.` | Only words, as large as they fit. |
| `show: Export` | The app. The camera glides over it from close by, then shows all of it when the music lands. It can be a step's label, a chapter, a time like `12.5s`, `start` or `end`. |
| `click: New project` | The button of this step. It rises out of the app and is pressed on a beat. |
| `point at: Total to pay` | What the pointer only went to, like a price or a message. The card that it is on rises, and nothing is pressed. |
| `type: Website` | The field or the dialog where a step typed this. |
| `end: showrun` | The name, with `line`, `link` and `icon`. |

`show`, `click`, `point at` and `type` can have a `text`. In every text, words between `*asterisks*` get the accent colour.

Each scene can also say:

| Option | What it does |
| --- | --- |
| `in: other.showrun` | Takes this scene from another demo. |
| `tone: dark` | The background: `dark`, `light` or `accent`. Otherwise Showrun changes it from scene to scene. |
| `beats: 8` | How long it lasts, from 2 to 32 beats. Four beats are about two seconds. |
| `near: Ama Darko` | Which one, when a label comes more than once: the one that the demo found beside this text. The whole card with both on it rises. |
| `number: 2` | The second step with this label. Without it, a label that comes again means the next step with it. |
| `at: 40% 12%` | For `click`, where the button is, when Showrun found the wrong place. For `show`, what the camera glides over first. |

### At the top

| Option | What it does |
| --- | --- |
| `demo: demo.showrun` | The demo of every scene that doesn't name another one. |
| `music: song.mp3` | Your own music. `on` is Showrun's, which is the default. `calm` is Showrun's too, with a piano and a soft beat, for films about people and care. `none` leaves only the clicks. |
| `tempo: 124` | Beats in a minute, from 60 to 180. Showrun's music has 124, and `calm` has 92. Set it to the tempo of your own music, so the cuts fall on its beat. |
| `colors:` with `accent: '#2f6bff'` | The colours `accent`, `dark` and `light`. Keep the quotes, because # begins a comment. |

Every file is next to the film, or in a folder beside it.

## Good to know

- **Record large.** From close by, a small recording looks soft. Make your app's window 1600 pixels wide or more, or raise the scale of your screen. Showrun says so when a recording is too small.
- **The film uses the recording, not your edits.** Zooms, backgrounds, captions, cursor effects and the webcam stay out, because the film has its own camera. What your project crops away stays away.
- **Blurs.** Showrun doesn't make films of projects with a blurred part, because the recording underneath isn't blurred. Record again without what should stay hidden.
- **Steps.** `click` and `type` need a demo whose steps Showrun knows, which is every demo that it recorded. What you type yourself is never saved, so `type` works for demos by an agent or a script.
- **The music is Showrun's own.** It is made from scratch for every film, note by note, so nobody has rights to it. Sound of the recording itself isn't used.
- **Time.** The work is done by your graphics card. Without one, as on GitHub's computers, set `RECORDLY_IGNORE_GPU_BLOCKLIST=1`, which makes it several times as fast there.
