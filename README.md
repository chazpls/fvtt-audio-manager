# Foundry Audio Manager

A Foundry VTT v14 module for building reusable multi-layer soundscapes, virtual track sets, and a one-shot sound effects (SFX) soundboard directly from your existing Foundry playlists, with crossfading, a live mixer, hotbar macros, and scene and combat automation.

## Overview

Managing layered audio in Foundry's default **Playlists** sidebar gets cluttered fast. **Foundry Audio Manager** gives GMs a dedicated panel built for how sessions are actually prepped and run:

- **No duplicate tracks or copy-pasted playlists:** Reuse tracks and playlists you've already uploaded across multiple **Soundscapes** and virtual **Track Sets**, so the same track can live in both *Regular Combat* and *Boss Combat* without configuring it twice.
- **Pre-made soundscapes or live layering:** Bundle music and ambience into a single one-click soundscape ahead of time, or layer weather, crowd noise, and music together on the fly with smart crossfading.
- **Multi-track SFX stingers:** Search your audio library to fire one-shot sound effects, or chain multiple tracks with per-track start delays (for example, a rockslide with *rumbling*, a 3-second delay, and a *crash*).
- **Drag-and-drop hotbar macros:** Drag any Audio Manager tab, soundscape, or stinger onto the Foundry macro bar to create a macro, automatically organized into an **Audio Manager** folder in your **Macros** sidebar.
- **Unified scene and combat automation:** Trigger multiple soundscapes simultaneously on scene activation or combat start, with per-scene combat overrides and automatic restoration when combat ends.

## At a glance

| Feature | What it does |
| --- | --- |
| **Soundscapes** | Combine playlists, individual tracks, and track sets with categories, `#tags`, per-item volume, crossfade duration, and GM-only **Preview (Local)**. |
| **Track Sets** | Reusable virtual playlists (shuffle or sequential) built from tracks across any of your Foundry playlists. |
| **SFX / Stingers** | Single or multi-track combo sound effects with per-track delays, channel routing (`interface`, `environment`, `music`), custom icons and colors, and synced multi-client playback. |
| **Live Mixer** | Persistent bar to adjust volume, mute, skip tracks in a track set, or stop active tracks and stingers. |
| **Automation** | Searchable scene and soundscape libraries (with a **Shown in Navigation only** filter), per-scene **Combat Start** rules (**Replace Primary**, **Replace All**, or **Layer**), and fallback to a default combat trigger. |
| **Keyboard shortcuts** | **Ctrl+M** (**Soundscapes**) and **Ctrl+Alt+M** (**SFX / Stingers**), configurable in Foundry's **Configure Controls**. |

## Installation

> **Requirements:** Foundry VTT v14 (GM permissions required to manage world audio).

1. In Foundry VTT, open the **Add-on Modules** tab and click **Install Module**.
2. Paste the following URL into the **Manifest URL** field at the bottom of the window:
   ```text
   https://github.com/chazpls/fvtt-audio-manager/releases/latest/download/module.json
   ```
3. Click **Install**, then enable **Foundry Audio Manager** in your world's **Manage Modules** settings.

## Quick start

1. **Open Audio Manager:** Use any of these options:
   - Click **Audio Manager** in the **Playlists** sidebar header.
   - Click **Audio Manager** under the **Ambient Sounds** scene controls.
   - Press **Ctrl+M** (**Soundscapes**) or **Ctrl+Alt+M** (**SFX / Stingers**).
2. **Build your audio:**
   - **Soundscapes** tab: Click **New Soundscape**, add playlists, tracks, or track sets from your Foundry library, balance levels with **Preview (Local)**, and click **Save Soundscape**.
   - **Track Sets** tab: Click **New Track Set** to build a shuffle or sequential pool of tracks you can reuse across soundscapes.
   - **SFX / Stingers** tab: Click **+** next to any track in the **Audio Library** panel (or click **New Stinger**) to create a one-shot or multi-track delayed combo stinger.
   - **Automation** tab: Configure a default combat trigger, or click **+ Scene Activation Trigger** to assign activation and per-scene combat soundscapes to a scene.
3. **Macros and API (optional):** Drag any tab, soundscape card, or stinger tile onto your hotbar to create a macro, or call the module API directly:
   ```js
   const fam = game.modules.get("foundry-audio-manager").api;

   // Open or toggle a specific tab
   fam.open({ tab: "soundscapes", toggle: true });

   // Inspect IDs from your saved library
   console.log(fam.store.getSoundscapes(), fam.store.getStingers());

   // Trigger playback (replace placeholders with IDs from store)
   fam.playSoundscape("<soundscape-id>");
   fam.toggleLayer("<soundscape-id>");
   fam.playStinger("<stinger-id>");
   fam.stopAll({ fadeMs: 1000 });
   ```

## License

This project is licensed under the [MIT License](https://opensource.org/license/mit). See [LICENSE](LICENSE) for details.
