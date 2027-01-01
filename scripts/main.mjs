import { AudioManagerApp } from "./apps/audio-manager-app.mjs";
import { MODULE_ID } from "./constants.mjs";
import { AudioEngine } from "./engine.mjs";
import { registerHotbarDrop } from "./macros.mjs";
import { AudioManagerStore } from "./store.mjs";
import { TriggerManager } from "./triggers.mjs";

Hooks.once("init", () => {
  AudioManagerStore.registerSettings();

  game.keybindings.register(MODULE_ID, "openSoundscapes", {
    name: "FAM.Keybindings.OpenSoundscapesName",
    hint: "FAM.Keybindings.OpenSoundscapesHint",
    editable: [{ key: "KeyM", modifiers: ["Control"] }],
    restricted: true,
    onDown: () => {
      AudioManagerApp.open({ tab: "tracksets", toggle: true });
      return true;
    }
  });

  game.keybindings.register(MODULE_ID, "openStingers", {
    name: "FAM.Keybindings.OpenStingersName",
    hint: "FAM.Keybindings.OpenStingersHint",
    editable: [{ key: "KeyM", modifiers: ["Control", "Alt"] }],
    restricted: true,
    onDown: () => {
      AudioManagerApp.open({ tab: "stingers", toggle: true });
      return true;
    }
  });
});

Hooks.once("ready", async () => {
  await AudioManagerStore.migrateIfNeeded();
  AudioEngine.registerSocket();
  AudioEngine.registerTrackSetInterceptor();
  TriggerManager.registerHooks();
  registerHotbarDrop();

  // Expose public module API for macros and other modules
  const mod = game.modules.get(MODULE_ID);
  if (mod) {
    mod.api = {
      open: opts => AudioManagerApp.open(opts),
      playTrackSet: (id, opts) => AudioEngine.playTrackSet(id, opts),
      playTracklist: (id, opts) => AudioEngine.playTrackSet(id, opts),
      stopTrackSet: id => AudioEngine.stopTrackSet(id),
      stopTracklist: id => AudioEngine.stopTrackSet(id),
      playSoundscape: (id, opts) => AudioEngine.playSoundscape(id, opts),
      toggleLayer: id => AudioEngine.toggleLayer(id),
      playStinger: id => AudioEngine.playStinger(id),
      playSfx: id => AudioEngine.playStinger(id),
      stopAll: opts => AudioEngine.stopAll(opts),
      store: AudioManagerStore
    };
  }
});

// Add an "Audio Manager" button to the Playlists sidebar header (GM only)
Hooks.on("renderPlaylistDirectory", (app, html) => {
  if (!game.user.isGM) return;
  const headerActions = html.querySelector(".header-actions");
  if (!headerActions || headerActions.querySelector(".fam-open-manager")) return;

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "fam-open-manager";
  btn.innerHTML = `<i class="fa-solid fa-sliders"></i> ${game.i18n.localize("FAM.OpenButton")}`;
  btn.addEventListener("click", () => AudioManagerApp.open());
  headerActions.appendChild(btn);
});

// Add a Scene Controls button under the Ambient Sounds layer (v14 Record format)
Hooks.on("getSceneControlButtons", controls => {
  if (!game.user?.isGM) return;
  const soundsControl = controls.sounds;
  if (!soundsControl?.tools) return;

  soundsControl.tools.audioManager = {
    name: "audioManager",
    title: "FAM.OpenButton",
    icon: "fa-solid fa-sliders",
    button: true,
    visible: true,
    order: 99,
    onChange: () => AudioManagerApp.open()
  };
});
