---
name: Showrun
description: A viewfinder for recording polished desktop demos, by hand or by an AI agent.
colors:
  cobalt: "oklch(55% 0.19 265)"
  tally-red: "oklch(63% 0.23 27)"
  charcoal-bg: "oklch(22% 0 0)"
  charcoal-surface: "oklch(25.5% 0 0)"
  charcoal-raised: "oklch(29% 0 0)"
  charcoal-text: "oklch(95% 0 0)"
  charcoal-muted: "oklch(72% 0 0)"
  light-bg: "oklch(97% 0 0)"
  light-surface: "oklch(100% 0 0)"
  ink: "oklch(20% 0 0)"
  light-muted: "oklch(48% 0 0)"
typography:
  headline:
    fontFamily: "Geist, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "22px"
    fontWeight: 600
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Geist, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 500
    letterSpacing: "-0.003em"
  body:
    fontFamily: "Geist, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    letterSpacing: "-0.003em"
    fontFeature: "\"ss01\", \"cv11\""
  label:
    fontFamily: "Geist, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 500
    letterSpacing: "-0.003em"
  timecode:
    fontFamily: "Geist Mono, ui-monospace, Menlo, Consolas, monospace"
    fontSize: "13px"
    fontWeight: 500
    letterSpacing: "0em"
    fontFeature: "\"tnum\""
rounded:
  all: "6px"
  record-key: "12px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.light-surface}"
    rounded: "{rounded.all}"
  record-key:
    backgroundColor: "{colors.tally-red}"
    textColor: "#ffffff"
    rounded: "{rounded.record-key}"
    size: "52px"
  recording-bar:
    backgroundColor: "oklch(20% 0 0)"
    textColor: "{colors.charcoal-text}"
    rounded: "{rounded.all}"
---

# Design System: Showrun

## The idea: the app is a viewfinder

The logo's four corners frame whatever is selected, and they slide to the next choice like a camera finding focus. Around them everything is neutral, flat and square-cut, so the recording is the only thing on screen with colour of its own.

The owner rejected pink accents and a warm, brownish dark theme. Both stay out.

The look lives in [showrun-studio.css](src/styles/showrun-studio.css). It is imported last, so it wins over HeroUI.

## Six rules

1. **One frame.** A selected thing gets the four corners and nothing else: no fill, no pill, no bar at its side. Lists and tabs use the shared [sliding highlight](src/components/ui/sliding-highlight.tsx). Tiles and timeline blocks use `.showrun-viewfinder`. The frame is blue on plain ground and white on pictures and coloured blocks.
2. **One corner.** Every box, button, dialog and bar uses `--radius` (6px). Only dots, faces and progress lines are round. The record key has 12px.
3. **Colour has a meaning.** Blue is selected or focused. Red is recording, deleting or an error. Buttons are ink: black on light, white on dark. A coloured thing that means none of these is a bug, except for the timeline, where each kind of block has its own flat colour.
4. **Flat panes.** A 1px line separates panes. No cards inside cards, no gradients, no glass. Only what floats (menus, dialogs, the recording bar) has a shadow.
5. **Two typefaces.** Geist for everything people read. Geist Mono only for time, size and shortcuts, never to make a label look technical.
6. **No warm grey.** The neutral colours have no tint, in both themes.

## Colours

| Token | Light | Dark |
|---|---|---|
| `--background` | `oklch(97% 0 0)` | `oklch(22% 0 0)` |
| `--surface` | `oklch(100% 0 0)` | `oklch(25.5% 0 0)` |
| `--foreground` (ink) | `oklch(20% 0 0)` | `oklch(95% 0 0)` |
| `--muted` | `oklch(48% 0 0)` | `oklch(72% 0 0)` |
| `--accent` (blue) | `oklch(55% 0.19 265)` | the same |
| `--showrun-tally` (red) | `oklch(63% 0.23 27)` | the same |

## Text

- **Headline** (600, 22px): page titles such as "Your projects".
- **Title** (500, 16px): dialogs and empty states.
- **Body** (400, 13–14px).
- **Label** (500, 12px, muted, `.showrun-label`): section heads in the sidebar and in menus. Not in capitals.

## Parts

- **Controls:** use the [shared components](src/components/ui) and HeroUI. Keep keyboard focus visible and give icon buttons accessible names.
- **Sliders** have a slim bar as their handle, like a fader on a mixing desk.
- **Recording bar:** charcoal in every theme. It carries no status label. Its menus are native menus drawn outside the bar's window.
- **Record tile:** the first tile on Home, dark in every theme, with the red record key inside the frame. Go live stands beside its name.
- **Timeline:** clip and zoom share the height equally until a third track appears. Then hovering a block expands its track and compacts the others. Moving through gaps, seeking or changing the selection keeps the last hovered track. Captions sit inside the clip and follow its height. The playhead is ink.

## Motion

- For resizing, use `.motion-height`, `.motion-reveal` or the shared `--ui-spring`. Its [critically damped spring](src/lib/uiSpring.ts) settles without overshooting.
- Use `--ui-feedback` (150ms) for colour and opacity and `--ui-enter` (180ms) for entrances. See [the shared motion styles](src/lib/uiMotion.css).
- Transition only what changes. Keep elements mounted so that quick selections can turn back midway. Gate custom springs with `motion-safe:` or `prefers-reduced-motion: no-preference`.
- What the pointer holds follows the pointer: the playhead and the trim handles stay aligned with time.
