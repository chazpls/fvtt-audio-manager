# Foundry Audio Manager

A Foundry VTT v14 module that overhauls the management of sounds in your game via a GM audio console. Mix music, ambience, and weather on a category-based board, save mixes as one-click soundscapes, fire sound effects from a soundboard, automate audio for scenes and combat, and bulk-import audio files.

![Foundry Audio Manager Mixing Board showing Music, Ambience, and Weather columns with active tracklists and the Live Mixer footer](docs/images/mixing-board.jpg)

## Overview

Foundry Audio Manager gives GMs a dedicated window to easily manage music, ambience, and sound effects during your game:

- **Mix live on the Mixing Board:** Sort your tracklists into category columns (Music, Ambience, Weather) so you can swap the music while the rain keeps playing.
- **Create layered soundscape presets:** Combine tracklists with custom volume balances for one-click scene audio, or save a live mix as a preset on the spot.
- **No duplicate tracks:** Reuse tracks you've already uploaded across as many tracklists and soundscapes as you want.
- **Import in bulk:** Bring in whole folders of audio files straight into Foundry playlists in one step.

## At a glance

| Feature | What it does |
| --- | --- |
| **Mixing Board** | Play, swap, and layer tracklists across category columns during a session. |
| **Tracklists** | Reusable shuffle or sequential pools built from tracks in any of your Foundry playlists. |
| **Soundscapes** | Saved multi-layer mixes of tracklists (and optional one-off tracks) with custom volumes. |
| **SFX** | A soundboard for one-shot or delayed multi-track sound effects synced to all players. |
| **Live Mixer** | A persistent footer bar to balance volumes, mute, skip, or fade out active audio. |
| **Automation** | Automatically trigger tracklists when a scene activates or combat starts, and optionally restore your previous mix when combat ends. |
| **Import** | Bulk-import new tracks from your Foundry Data folder or upload files directly from your computer. |
| **Hotbar macros** | Drag any tab, tracklist, soundscape, or sound effect onto Foundry's macro hotbar. |

## Screenshots

<details>
<summary>More screenshots (SFX soundboard, automation, and bulk import)</summary>

### SFX soundboard

![SFX soundboard showing categorized sound effect tiles with custom icons and the collapsed Live Mixer bar](docs/images/sfx-soundboard.jpg)

### Scene and combat automation

![Scene Activation Trigger editor showing the Scenes Library, Tracklists picker, and Scene Activation and Combat Start trigger lists](docs/images/scene-automation.jpg)

### Bulk audio import

![Import tab showing subfolder filter pills, target playlist and audio channel defaults, and staged audio tracks ready to import](docs/images/bulk-import.jpg)

</details>

## Installation

> **Requirements:** Foundry VTT v14. You need GM permissions to manage world audio.

1. In Foundry VTT, open the **Add-on Modules** tab and select **Install Module**.
2. Paste this URL into the **Manifest URL** field:
   ```text
   https://github.com/chazpls/fvtt-audio-manager/releases/latest/download/module.json
   ```
3. Select **Install**, then turn on **Foundry Audio Manager** in your world's **Manage Modules** settings.

## Quick start

### Open Audio Manager

Use any of these options:

- Select **Audio Manager** in the **Playlists** sidebar header.
- Select **Audio Manager** under the **Ambient Sounds** scene controls.
- Press **Ctrl+M** to open the **Mixing Board**, or **Ctrl+Alt+M** to open **SFX**. You can rebind both in **Configure Controls**.

### Shortcuts

| Shortcut | Action |
| --- | --- |
| **/** | Focus the search box on the current tab. |
| **Escape** | Clear the focused search box. |
| **Shift+click** on **Play** or **Swap** | Replace all active tracklists. |
| **Shift+click** on **+ All** in **Quick Add** | Add each track in a playlist as its own tracklist. |
| **Shift+click** on a playing sound effect | Play it again on top instead of stopping it. |

To see these in the app, select the **?** button next to the tabs.

## Module API

Drag items to the hotbar for the simplest macros, or call the API directly from a script macro or another module:

```js
const fam = game.modules.get("foundry-audio-manager").api;

// Open or toggle a tab: "tracksets", "soundscapes", "stingers", "automation", or "import"
fam.open({ tab: "tracksets", toggle: true });

// Look up IDs from your saved library
console.log(fam.store.getTracklists(), fam.store.getSoundscapes(), fam.store.getSfx());

// Control playback (replace the placeholders with IDs from the store)
fam.playTracklist("<tracklist-id>");
fam.stopTracklist("<tracklist-id>");
fam.playSoundscape("<soundscape-id>");
fam.toggleLayer("<soundscape-id>");
fam.playSfx("<sfx-id>");
fam.stopAll({ fadeMs: 1000 });
```

## License

This project is licensed under the [MIT License](https://opensource.org/license/mit). See [LICENSE](LICENSE) for details.
