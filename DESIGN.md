---
name: Showrun
description: A control room for recording polished desktop demos, by hand or by an AI agent.
colors:
  cobalt: "oklch(55% 0.19 265)"
  tally-red: "oklch(63% 0.23 27)"
  charcoal-bg: "oklch(22% 0 0)"
  charcoal-surface: "oklch(25.5% 0 0)"
  charcoal-raised: "oklch(29% 0 0)"
  charcoal-text: "oklch(95% 0 0)"
  charcoal-muted: "oklch(72% 0 0)"
  paper-bg: "oklch(96.6% 0.007 75)"
  paper-surface: "oklch(99.4% 0.003 80)"
  paper-text: "oklch(22% 0.018 45)"
  paper-muted: "oklch(49% 0.016 50)"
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
    fontSize: "11px"
    fontWeight: 600
    letterSpacing: "0.06em"
  timecode:
    fontFamily: "Geist Mono, ui-monospace, Menlo, Consolas, monospace"
    fontSize: "13px"
    fontWeight: 500
    letterSpacing: "0em"
    fontFeature: "\"tnum\""
rounded:
  control: "8px"
  bar: "10px"
  record-key: "14px"
  full: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
components:
  button-primary:
    backgroundColor: "{colors.cobalt}"
    textColor: "#ffffff"
    rounded: "{rounded.control}"
  record-key:
    backgroundColor: "{colors.tally-red}"
    textColor: "#ffffff"
    rounded: "{rounded.record-key}"
    size: "52px"
  recording-bar:
    backgroundColor: "{colors.charcoal-surface}"
    textColor: "{colors.charcoal-text}"
    rounded: "{rounded.bar}"
    padding: "7px 10px 7px 12px"
  input-field:
    backgroundColor: "{colors.charcoal-bg}"
    textColor: "{colors.charcoal-text}"
    rounded: "{rounded.control}"
---

# Design System: Showrun

## Overview

**Creative North Star: "The Control Room"**

Showrun is the desk a take is directed from. Surfaces are calm and neutral so the recording is the only thing on screen with real colour. One cobalt signal marks what is selected, focused or primary; red means recording and nothing else. Structure comes from hairline borders and tonal steps, not shadows.

The interface is an Operate surface: dense where the editor needs it, quiet everywhere else, and built on patterns people already know. Personality lives in precise details: the viewfinder corner brackets from the logo frame anything that records, timers read like a timecode, and corners are crisp.

The owner rejected the previous pink accents and the warm, brownish dark theme; both are retired.

**Key Characteristics:**
- Neutral charcoal dark theme, warm paper light theme, one cobalt accent.
- Red reserved for recording and destructive states.
- Hairlines and tonal layering instead of drop shadows.
- One sans family; monospace only for measurements.
- Viewfinder brackets on recording surfaces, echoing the logo.

## Colors

A neutral ground with one cool signal colour and one hot recording colour.

### Primary
- **Signal Cobalt** (`oklch(55% 0.19 265)`, about #3967DF): primary buttons, links, focus rings, the selected theme card, active navigation icons and text selection. White text on it meets WCAG AA (5.0:1). Defined once as `--accent` in `src/index.css`.

### Secondary
- **Tally Red** (`oklch(63% 0.23 27)`): the record key, the record tile on Home and anything live. Defined as `--showrun-tally`.

### Neutral
- **Charcoal ground** (`oklch(22% 0 0)`): dark-theme page background.
- **Charcoal surface / raised** (`oklch(25.5% 0 0)` / `oklch(29% 0 0)`): panels, cards and the recording bar; each step up is about 3.5% lighter, with no hue.
- **Charcoal text / muted** (`oklch(95% 0 0)` / `oklch(72% 0 0)`): primary and secondary text in dark mode.
- **Paper ground / surface** (`oklch(96.6% 0.007 75)` / `oklch(99.4% 0.003 80)`): light-theme background and panels, faintly warm.
- **Ink / muted ink** (`oklch(22% 0.018 45)` / `oklch(49% 0.016 50)`): light-theme text.
- **Hairline**: the foreground at 11% (`--showrun-hairline`) for card borders; `--border` and `--separator` for the rest.

The theme tokens live in `src/styles/showrun-studio.css`, which is unlayered and imported after `src/index.css` so it wins over HeroUI's themes.

### Named Rules
**The One Signal Rule.** Cobalt is the only accent. It marks state (selected, focused, primary), never decoration. No second accent, no gradients in the interface.

**The Red Means Rolling Rule.** Red appears only for recording and for destructive or error states. A red element that is neither is a bug.

**The No Warm Charcoal Rule.** Dark-theme neutrals have zero chroma. Never tint them warm.

## Typography

**Body and display font:** Geist (with Inter, system-ui)
**Measurement font:** Geist Mono

**Character:** One clean grotesque for everything people read, so the tool feels engineered rather than styled; a mono face only where digits must align.

### Hierarchy
- **Headline** (600, 22px, -0.02em): page titles such as "Your projects" and "General".
- **Title** (500, 16px): empty-state headings and dialog titles.
- **Body** (400, 13–14px, -0.003em, stylistic sets ss01 and cv11): interface text and descriptions.
- **Label** (600, 11px, 0.06em, uppercase): sidebar and menu section heads (`.showrun-label`).
- **Timecode** (Geist Mono, tabular numbers): timers, durations, sizes and keyboard shortcuts.

### Named Rules
**The Measurement-Only Mono Rule.** Monospace is for numbers that must align (time, size, shortcuts). Never use it to make a label look "technical".

**The One Family Rule.** Headings use Geist too. Do not add a display face.

## Layout

The editor window is a fixed sidebar (192–224px) beside a framed content stage with a hairline border. Content inside the stage uses an 8px-based rhythm (4, 8, 12, 16, 24). Settings is a two-column layout: a section list on the left, a single settings column on the right, with rows separated by hairlines. The project library is a responsive grid of 4:3 tiles with the record tile first.

## Elevation & Depth

Flat by default. Depth comes from tonal steps between charcoal levels and from hairline borders. Shadows exist only where something actually floats above other content.

### Shadow Vocabulary
- **Surface** (`--surface-shadow`; dark: `0 0 0 1px oklch(100% 0 0 / 0.08)`): a hairline ring on panels, not a drop shadow.
- **Overlay** (`--overlay-shadow`; dark: `0 0 0 1px oklch(100% 0 0 / 0.1), 0 16px 40px -12px oklch(0% 0 0 / 0.6)`): menus, popovers and dialogs.
- **Record key** (`0 6px 14px -6px oklch(0% 0 0 / 0.6)`, deepening on hover): the one control that lifts.

### Named Rules
**The Hairline Over Shadow Rule.** Cards and panels use a 1px hairline, never a soft drop shadow. A zero-offset coloured glow is never allowed.

## Shapes

Crisp, consistent corners: 8px (`--radius`, `--field-radius`) for controls, cards and fields, 10px for the recording bar, 14px for the record key, and full rounding only for toggles, pills and dots. Recordly's squircle corners are switched off. The viewfinder motif is four corner brackets (14px long, 1.5px thick) drawn inside a frame (`.showrun-viewfinder`); they show on the record tile always and on project thumbnails on hover.

## Components

### Controls
Reuse the [shared UI components](src/components/ui) and the surrounding HeroUI patterns. Use theme tokens for surfaces, text, borders and focus. Keep keyboard focus visible and give icon buttons accessible names.

### Buttons
- **Shape:** 8px corners.
- **Primary:** cobalt fill, white text.
- **Secondary / ghost:** neutral `--default` fill or transparent, foreground text; links in cobalt.
- **Hover / focus:** colour shifts on `--ui-feedback`; a visible cobalt focus ring.

### Cards / Containers
- **Corner style:** 8px.
- **Background:** `--surface` on the ground colour.
- **Border:** 1px hairline; no drop shadow.

### Inputs / Fields
- **Style:** 1px `--field-border`, `--field-background`, 8px corners.
- **Focus:** border mixes 65% cobalt with a 3px cobalt ring at 12%.

### Navigation
The sidebar's active item sits on the shared sliding highlight with its icon in cobalt; inactive items are muted. Never mark the active item with a bar down one side.

### Recording bar
A small charcoal console in every theme (10px corners, hairline border): record key, source picker, mic, webcam and countdown buttons, and editor and close buttons. Its mic, webcam and countdown menus are native OS menus drawn outside the bar's window, with an in-app fallback. It carries no status label.

### Record tile and record key
The first tile on Home is a dark "monitor" in every theme, framed by viewfinder brackets, with the red record key (52px, 14px corners, white dot).

### Timeline
Clip and zoom share the available height equally until a third track appears. Then hovering a block expands its track and compacts the others. Moving through gaps, seeking or changing selection preserves the last hovered track. Captions sit inside the clip and follow its height.

### Motion
- For resizing, use `.motion-height`, `.motion-reveal` or the shared `--ui-spring`. Its [critically damped spring](src/lib/uiSpring.ts) settles without overshooting nearby controls.
- Use `--ui-feedback` (150ms) for color and opacity changes and `--ui-enter` (180ms) for entrances. See [the shared motion styles](src/lib/uiMotion.css) for existing classes.
- Transition only the properties that change. Keep elements mounted so rapid selections can reverse mid-transition. Gate custom spring transitions with `motion-safe:` or `prefers-reduced-motion: no-preference`.
- Keep direct manipulation tied to the pointer. A timeline row can spring to a new height while the playhead and trim handles stay aligned with time.

## Do's and Don'ts

### Do:
- **Do** use `--accent` (Signal Cobalt) for the one primary action, the focused control and the selected item.
- **Do** separate panels with hairlines and tonal steps between charcoal levels.
- **Do** frame recording surfaces with the viewfinder brackets.
- **Do** set timers, durations and shortcuts in Geist Mono with tabular numbers.
- **Do** keep keyboard focus visible and give icon buttons accessible names.

### Don't:
- **Don't** use pink or rose accents, or warm brown tints in the dark theme; both were rejected.
- **Don't** use red for anything other than recording, destructive actions and errors.
- **Don't** mark the active item with a bar down one side; use the highlight and a cobalt icon.
- **Don't** use monospace for labels or decoration.
- **Don't** add soft drop shadows or coloured glows to cards and panels.
- **Don't** use the Recordly name, logo or squircle signature.
