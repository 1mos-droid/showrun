# Live mode

Live mode shows a window of yours in a call or a stream, with Showrun's look, while you use it: your background, rounded corners, zooms, a smooth pointer where the desktop allows it, and click effects if you have chosen one in the editor. People see it as it happens. Nothing has to be edited afterwards.

## Go live

1. Open Showrun's Home and press **Go live**. The recording bar asks what to show. One window is best: nothing else on your screen can get into the picture.
2. The **Showrun Live** window opens. Share this window in your call, or add it to OBS. It never has buttons, because everyone sees it.
3. Move it to another workspace or screen if it is in your way: drag it anywhere. Don't minimise it.
4. Press **Go on air** in the recording bar.

| | |
| --- | --- |
| **Ready** | People already see the picture. Check it, draw blur boxes, and choose the live settings (the gear). |
| **On air** | The take is being saved. |
| **On hold** | The picture stands still. What you do meanwhile is never shown, and isn't in the take. |

While you work, two keys do the rest:

| Key | What it does |
| --- | --- |
| `Ctrl+Alt+Z` (`⌥⌘Z` on a Mac) | Zooms in and out |
| `Ctrl+Alt+P` (`⌥⌘P` on a Mac) | Holds the picture, and goes on |

The recording bar names the keys that work. One that already does something else on your computer stays as it is. On Hyprland, Showrun adds the keys when you go live and takes them away at the end.

The keys on GNOME and KDE with Wayland haven't been tried yet. The buttons in the recording bar always work.

## The zoom

A click zooms in. The camera follows the pointer, and goes back 2 seconds after the last click. A click zooms only while **Auto-apply fresh recording zooms** is on in Showrun's settings.

After the shortcut, moving the pointer also keeps the camera close. So you can point at something without clicking.

The background, the pointer and everything else come from the editor's own settings. Change them there.

## What nobody should see

- **Blur boxes.** In **Ready**, choose **Blur parts of the picture** and drag over what is private. A box belongs to a place in the window, not to the text in it. If you scroll or change the window's size, the text may move out of the box, so check it again.
- **Notifications.** Showrun turns them off while you are live and puts everything back afterwards, also after a crash. This works with dunst, swaync, GNOME and KDE. mako needs a mode that hides notifications in `~/.config/mako/config`:

  ```
  [mode=do-not-disturb]
  invisible=1
  ```

  Without a way to turn them off, the recording bar says so before you go on air.
- **A whole screen** shows everything that is on it. The recording bar warns you. Keep the Showrun Live window on another screen, or people see a picture in a picture.
- **Agents** can't touch your screen while you are live. Hidden screens and phones go on working.

If you close the window that you show, people see only the background. Press **Choose again** and pick another one. The call goes on with the same Showrun Live window.

## Afterwards

After **Stop**, the take opens in the editor, with zooms already suggested. Turn this off with **Save the take** in the live settings, for example when it slows your computer down.

- If you used the zoom key, the editor adds only those zooms. **Suggest Zooms from Cursor** adds the ones for your clicks.
- The take has **no sound**. Record the call itself for that.
- It is the plain window, 30 pictures a second and at most 2560×1440.
- **The saved video isn't blurred.** In the editor, each blur box is a mask over the whole length, and exports are blurred. Don't pass on the file in your recordings folder itself.
- If you had to choose again while on air, there is a take for each window. The last one opens. The others are in your recordings folder: open them with **Import** in Home.
- When you add a take to another video, its masks don't come along. Draw them again there.

## With OBS

Turn on **0.7 seconds late, for OBS** in the live settings. The camera then starts to move before you click, as it does in an edited video. Give your sound a sync offset of 700 ms in OBS (Advanced Audio Properties).

Don't use this in a call. You would hear answers to things that people haven't seen yet.

## Showrun Camera (Linux)

Calls can also take the picture as a camera, so you don't have to share a window. OBS can use it too.

Linux needs a virtual camera for this. Turn on **Showrun Camera** in the live settings, and Showrun shows the commands for your system. It never installs anything itself. On Arch they are:

```
sudo pacman -S --needed v4l2loopback-dkms linux-headers
echo 'options v4l2loopback exclusive_caps=1 card_label="Showrun Camera"' | sudo tee /etc/modprobe.d/showrun-camera.conf
echo v4l2loopback | sudo tee /etc/modules-load.d/showrun-camera.conf
sudo modprobe v4l2loopback
```

`exclusive_caps=1` is what makes Chrome and most calls see it. Then choose **Showrun Camera** in your call.

- It has 1280×720, or 1920×1080 with the OBS setting.
- The camera appears once Showrun is **Ready**. Open the call after that, or reload it.
- After **Stop**, a call that still has the camera on gets a black picture. When you go live again, it shows the new picture by itself.
- While a call has the camera on, it keeps its size, also when you turn the OBS setting on.
- Calls squeeze a camera harder than a shared window. For small text, share the window.

If another program already feeds the camera, such as OBS's own virtual camera, Showrun tells you.

## What works where

| Desktop | Look and zoom | Pointer | Showrun Camera |
| --- | --- | --- | --- |
| Linux on Hyprland | Yes | Showrun's own: smooth, and in your style | Yes |
| Linux on X11 | Yes | The normal one | Yes |
| GNOME, KDE and other Wayland desktops | The look. Zooms only with the shortcut, to the middle | The normal one | Yes |
| Windows | Yes | The normal one | No |
| macOS | Yes | The normal one | No |

Only Hyprland gives Showrun a picture without the normal pointer. Everywhere else a second one would only chase it, also in the editor afterwards. Some Windows computers leave the pointer out of a shared window. Showrun notices that after a few seconds and draws its own.

To see how late the picture is on your computer, and how much work it makes, run `npm run live:check` in a copy of the source code.
