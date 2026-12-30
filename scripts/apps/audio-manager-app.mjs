import { HOOKS, ICON_CHOICES, MODULE_ID } from "../constants.mjs";
import { AudioEngine } from "../engine.mjs";
import { MACRO_DRAG_TYPE } from "../macros.mjs";
import { AudioManagerStore } from "../store.mjs";
import { buildAudioLibrary, sliderToVolume, volumeToPercent, volumeToSlider } from "../utils.mjs";
import { SceneTriggerEditorApp } from "./scene-trigger-editor-app.mjs";
import { SoundscapeEditorApp } from "./soundscape-editor-app.mjs";
import { StingerEditorApp } from "./stinger-editor-app.mjs";
import { TrackSetEditorApp } from "./trackset-editor-app.mjs";

const { ApplicationV2, DialogV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * Main floating Audio Manager window with Soundscapes, SFX/Stingers,
 * Automation tabs, and a persistent Live Mixer bar.
 */
export class AudioManagerApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static #instance = null;

  /**
   * Open (or toggle) the Audio Manager window, optionally targeting a specific tab.
   * @param {object} [options]
   * @param {"soundscapes"|"tracksets"|"stingers"|"automation"|null} [options.tab=null]
   * @param {boolean} [options.toggle=false]  Close the window if already open on that tab
   */
  static open({ tab = null, toggle = false } = {}) {
    if (!game.user.isGM) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.GMOnly"));
      return null;
    }

    const validTabs = new Set(this.TABS.primary.tabs.map(t => t.id));
    const targetTab = tab && validTabs.has(tab) ? tab : null;

    if (this.#instance?.rendered) {
      const currentTab = this.#instance.tabGroups.primary ?? this.TABS.primary.initial;
      if (this.#instance.minimized) {
        if (targetTab && currentTab !== targetTab) {
          this.#instance.changeTab(targetTab, "primary");
        }
        this.#instance.maximize().then(() => this.#instance?.bringToFront());
        return this.#instance;
      }
      if (toggle && (!targetTab || currentTab === targetTab)) {
        this.#instance.close();
        return this.#instance;
      }
      if (targetTab && currentTab !== targetTab) {
        this.#instance.changeTab(targetTab, "primary");
      }
      this.#instance.bringToFront();
      return this.#instance;
    }

    this.#instance ??= new AudioManagerApp();
    if (targetTab) this.#instance.tabGroups.primary = targetTab;
    this.#instance.render({ force: true });
    return this.#instance;
  }

  constructor(options = {}) {
    super(options);
    this.selectedCategory = "";
    this.searchQuery = "";
    this.trackSetSearchQuery = "";
    this.selectedStingerCategory = "";
    this.stingerSearchQuery = "";
    this.stingerLibrarySearch = "";
    this.#hookIds = [];
  }

  #hookIds;

  static DEFAULT_OPTIONS = {
    id: "foundry-audio-manager-app",
    classes: ["fam-window", "fam-manager-window"],
    position: {
      width: 880,
      height: 660
    },
    window: {
      title: "FAM.Title",
      icon: "fa-solid fa-sliders",
      resizable: true
    },
    actions: {
      selectCategory: AudioManagerApp.#onSelectCategory,
      createCategory: AudioManagerApp.#onCreateCategory,
      deleteCategory: AudioManagerApp.#onDeleteCategory,
      createSoundscape: AudioManagerApp.#onCreateSoundscape,
      editSoundscape: AudioManagerApp.#onEditSoundscape,
      deleteSoundscape: AudioManagerApp.#onDeleteSoundscape,
      playSoundscape: AudioManagerApp.#onPlaySoundscape,
      stopSoundscape: AudioManagerApp.#onStopSoundscape,
      toggleLayer: AudioManagerApp.#onToggleLayer,
      createTrackSet: AudioManagerApp.#onCreateTrackSet,
      editTrackSet: AudioManagerApp.#onEditTrackSet,
      deleteTrackSet: AudioManagerApp.#onDeleteTrackSet,
      selectStingerCategory: AudioManagerApp.#onSelectStingerCategory,
      createStinger: AudioManagerApp.#onCreateStinger,
      createStingerFromTrack: AudioManagerApp.#onCreateStingerFromTrack,
      editStinger: AudioManagerApp.#onEditStinger,
      deleteStinger: AudioManagerApp.#onDeleteStinger,
      playStinger: AudioManagerApp.#onPlayStinger,
      addSceneTrigger: AudioManagerApp.#onAddSceneTrigger,
      editSceneTrigger: AudioManagerApp.#onEditSceneTrigger,
      removeSceneTrigger: AudioManagerApp.#onRemoveSceneTrigger,
      toggleTrackMute: AudioManagerApp.#onToggleTrackMute,
      nextTrackInSet: AudioManagerApp.#onNextTrackInSet,
      stopTrack: AudioManagerApp.#onStopTrack,
      toggleStingerMute: AudioManagerApp.#onToggleStingerMute,
      stopStingerTrack: AudioManagerApp.#onStopStingerTrack,
      stopAll: AudioManagerApp.#onStopAll
    }
  };

  static TABS = {
    primary: {
      tabs: [
        { id: "soundscapes", icon: "fa-solid fa-layer-group", label: "FAM.Tabs.Soundscapes" },
        { id: "tracksets", icon: "fa-solid fa-list-ul", label: "FAM.Tabs.TrackSets" },
        { id: "stingers", icon: "fa-solid fa-bolt", label: "FAM.Tabs.Stingers" },
        { id: "automation", icon: "fa-solid fa-wand-magic-sparkles", label: "FAM.Tabs.Automation" }
      ],
      initial: "soundscapes"
    }
  };

  static PARTS = {
    tabs: {
      template: `modules/${MODULE_ID}/templates/manager-tabs.hbs`
    },
    soundscapes: {
      template: `modules/${MODULE_ID}/templates/tab-soundscapes.hbs`,
      scrollable: [".fam-scroll-area"]
    },
    tracksets: {
      template: `modules/${MODULE_ID}/templates/tab-tracksets.hbs`,
      scrollable: [".fam-scroll-area"]
    },
    stingers: {
      template: `modules/${MODULE_ID}/templates/tab-stingers.hbs`,
      scrollable: [".fam-scroll-area", ".fam-col-scroll"]
    },
    automation: {
      template: `modules/${MODULE_ID}/templates/tab-automation.hbs`,
      scrollable: [".fam-scroll-area"]
    },
    mixer: {
      template: `modules/${MODULE_ID}/templates/mixer-bar.hbs`,
      scrollable: [".fam-mixer-tracks"]
    }
  };

  /* -------------------------------------------- */
  /*  Lifecycle Hooks                             */
  /* -------------------------------------------- */

  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
    const refreshAll = () => {
      if (this.rendered) this.render();
    };
    const refreshMixer = () => {
      if (this.rendered) this.render({ parts: ["mixer", "soundscapes"] });
    };
    const refreshLibraries = () => {
      if (this.rendered) this.render({ parts: ["soundscapes", "tracksets", "stingers", "mixer"] });
    };
    const onUpdatePlaylistSound = (sound, changed) => {
      if (!this.rendered) return;
      const keys = Object.keys(changed).filter(k => k !== "_id");
      // Avoid replacing the mixer DOM while dragging a volume slider
      if (keys.length === 1 && keys[0] === "volume") {
        this.#syncMixerSoundVolume(sound);
        return;
      }
      refreshMixer();
    };
    const onUpdateScene = (scene, changed) => {
      if (!this.rendered) return;
      if ("name" in changed || "active" in changed) {
        this.render({ parts: ["automation"] });
      }
    };

    this.#hookIds = [
      [HOOKS.DATA_CHANGED, Hooks.on(HOOKS.DATA_CHANGED, refreshAll)],
      [HOOKS.STATE_CHANGED, Hooks.on(HOOKS.STATE_CHANGED, refreshMixer)],
      ["updatePlaylist", Hooks.on("updatePlaylist", refreshMixer)],
      ["updatePlaylistSound", Hooks.on("updatePlaylistSound", onUpdatePlaylistSound)],
      ["createPlaylist", Hooks.on("createPlaylist", refreshLibraries)],
      ["deletePlaylist", Hooks.on("deletePlaylist", refreshLibraries)],
      ["createPlaylistSound", Hooks.on("createPlaylistSound", refreshLibraries)],
      ["deletePlaylistSound", Hooks.on("deletePlaylistSound", refreshLibraries)],
      ["createScene", Hooks.on("createScene", () => this.rendered && this.render({ parts: ["automation"] }))],
      ["deleteScene", Hooks.on("deleteScene", () => this.rendered && this.render({ parts: ["automation"] }))],
      ["updateScene", Hooks.on("updateScene", onUpdateScene)]
    ];
  }

  /**
   * Update a track's slider, percentage label, and mute icon in-place without
   * tearing down the mixer DOM mid-drag.
   * @param {PlaylistSound} sound
   */
  #syncMixerSoundVolume(sound) {
    const playlistId = sound.parent?.id;
    if (!playlistId || !this.element) return;
    const row = this.element.querySelector(
      `.fam-mixer-track[data-playlist-id="${playlistId}"][data-sound-id="${sound.id}"]`
    );
    if (!row) return;

    const slider = row.querySelector(".fam-volume-slider");
    const pct = row.querySelector(".fam-volume-pct");
    const muteBtn = row.querySelector('button[data-action="toggleTrackMute"]');
    const muteIcon = muteBtn?.querySelector("i");
    const isMuted = sound.volume === 0;

    if (slider && document.activeElement !== slider) {
      slider.value = String(volumeToSlider(sound.volume));
    }
    if (pct && document.activeElement !== slider) {
      pct.textContent = `${volumeToPercent(sound.volume)}%`;
    }
    if (muteBtn) {
      muteBtn.classList.toggle("is-muted", isMuted);
      muteBtn.title = game.i18n.localize(isMuted ? "FAM.Mixer.Unmute" : "FAM.Mixer.Mute");
    }
    if (muteIcon) {
      muteIcon.classList.toggle("fa-volume-xmark", isMuted);
      muteIcon.classList.toggle("fa-volume-high", !isMuted);
    }
  }

  async _onClose(options) {
    for (const [name, id] of this.#hookIds) Hooks.off(name, id);
    this.#hookIds = [];
    return super._onClose(options);
  }

  /* -------------------------------------------- */
  /*  Context Preparation                         */
  /* -------------------------------------------- */

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    context.tabs = this._prepareTabs("primary");
    return context;
  }

  async _preparePartContext(partId, context, options) {
    context = await super._preparePartContext(partId, context, options);
    const categories = AudioManagerStore.getCategories();
    const catMap = new Map(categories.map(c => [c.id, c]));
    const state = AudioManagerStore.getRuntimeState();

    if (partId === "soundscapes") {
      context.tab = context.tabs.soundscapes;
      context.searchQuery = this.searchQuery;
      context.selectedCategory = this.selectedCategory;
      context.categories = categories.map(c => ({
        ...c,
        active: c.id === this.selectedCategory
      }));

      const all = AudioManagerStore.getSoundscapes();
      context.hasAnySoundscapes = all.length > 0;
      const q = this.searchQuery.trim().toLowerCase().replace(/^#/, "");

      context.soundscapes = all
        .filter(sc => {
          if (this.selectedCategory && sc.categoryId !== this.selectedCategory) return false;
          if (!q) return true;
          const inName = sc.name.toLowerCase().includes(q);
          const inTags = (sc.tags ?? []).some(t => t.includes(q));
          return inName || inTags;
        })
        .map(sc => {
          const cat = catMap.get(sc.categoryId);
          let hasMissing = false;
          for (const item of sc.items ?? []) {
            if (item.type === "trackset") {
              const ts = item.trackSetId ? AudioManagerStore.getTrackSet(item.trackSetId) : item;
              if (!ts || (ts.tracks ?? []).some(t => !game.playlists.get(t.playlistId)?.sounds.get(t.soundId))) {
                hasMissing = true;
                break;
              }
            } else {
              const pl = game.playlists.get(item.playlistId);
              if (!pl || (item.type === "sound" && !pl.sounds.get(item.soundId))) {
                hasMissing = true;
                break;
              }
            }
          }
          return {
            ...sc,
            categoryName: cat?.name ?? game.i18n.localize("FAM.Categories.Uncategorized"),
            categoryIcon: cat?.icon ?? "fa-solid fa-music",
            categoryColor: cat?.color ?? "#64748b",
            itemSummary: game.i18n.format("FAM.Soundscapes.TrackCount", { count: sc.items?.length ?? 0 }),
            hasMissing,
            isPrimary: state.primaryId === sc.id,
            isLayered: state.layerIds.includes(sc.id)
          };
        });
    }

    if (partId === "tracksets") {
      context.tab = context.tabs.tracksets;
      context.trackSetSearchQuery = this.trackSetSearchQuery;

      const allSets = AudioManagerStore.getTrackSets();
      const allSoundscapes = AudioManagerStore.getSoundscapes();
      context.hasAnyTrackSets = allSets.length > 0;

      const q = this.trackSetSearchQuery.trim().toLowerCase();
      context.trackSets = allSets
        .filter(ts => !q || ts.name.toLowerCase().includes(q))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(ts => {
          const usageCount = allSoundscapes.filter(sc =>
            (sc.items ?? []).some(i => i.type === "trackset" && i.trackSetId === ts.id)
          ).length;
          const trackNames = (ts.tracks ?? []).map(t => {
            const snd = game.playlists.get(t.playlistId)?.sounds.get(t.soundId);
            return snd?.name ?? game.i18n.localize("FAM.Common.MissingTrack");
          });
          return {
            ...ts,
            isShuffle: ts.mode !== "sequential",
            trackSummary: game.i18n.format("FAM.TrackSets.TrackCount", { count: trackNames.length }),
            usageSummary: game.i18n.format("FAM.TrackSets.UsageCount", { count: usageCount }),
            previewTracks: trackNames.slice(0, 4),
            moreCount: Math.max(0, trackNames.length - 4)
          };
        });
    }

    if (partId === "stingers") {
      context.tab = context.tabs.stingers;
      context.stingerSearchQuery = this.stingerSearchQuery;
      context.stingerLibrarySearch = this.stingerLibrarySearch;
      context.selectedStingerCategory = this.selectedStingerCategory;
      context.stingerCategories = categories.map(c => ({
        ...c,
        active: c.id === this.selectedStingerCategory
      }));

      // Left-hand searchable audio library
      context.libraryPlaylists = buildAudioLibrary(this.stingerLibrarySearch);

      // Right-hand stinger soundboard
      const all = AudioManagerStore.getStingers();
      context.hasAnyStingers = all.length > 0;
      const q = this.stingerSearchQuery.trim().toLowerCase().replace(/^#/, "");

      context.stingers = all
        .filter(st => {
          if (this.selectedStingerCategory && st.categoryId !== this.selectedStingerCategory) return false;
          if (!q) return true;
          const inName = st.name.toLowerCase().includes(q);
          const inTags = (st.tags ?? []).some(t => t.includes(q));
          return inName || inTags;
        })
        .map(st => {
          const trackCount = st.tracks?.length ?? 0;
          const firstVol = st.tracks?.[0]?.volume ?? st.volume ?? 0.9;
          const metaLabel = trackCount > 1
            ? `${trackCount} tracks · ${st.channel}`
            : `${volumeToPercent(firstVol)}% · ${st.channel}`;
          return {
            ...st,
            metaLabel
          };
        });
    }

    if (partId === "automation") {
      context.tab = context.tabs.automation;
      const triggers = AudioManagerStore.getTriggers();
      const soundscapes = AudioManagerStore.getSoundscapes();

      context.allSoundscapes = soundscapes.map(sc => ({
        id: sc.id,
        name: sc.name,
        isCombatSelected: triggers.combat.soundscapeId === sc.id
      }));

      context.combat = {
        ...triggers.combat,
        isOverride: triggers.combat.mode !== "layer",
        isLayer: triggers.combat.mode === "layer"
      };

      // Only list scenes that have configured triggers (activation and/or per-scene combat)
      const scMap = new Map(soundscapes.map(sc => [sc.id, sc]));
      context.configuredScenes = Object.entries(triggers.scenes ?? {})
        .map(([sceneId, cfg]) => {
          const scene = game.scenes.get(sceneId);
          if (!scene) return null;
          const activation = (cfg?.activation ?? []).map((id, idx) => ({
            id,
            name: scMap.get(id)?.name ?? game.i18n.localize("FAM.Common.Missing"),
            isPrimary: idx === 0
          }));
          const combatSoundscapes = (cfg?.combat?.items ?? []).map(item => ({
            id: item.id,
            name: scMap.get(item.id)?.name ?? game.i18n.localize("FAM.Common.Missing"),
            isLayer: item.mode === "layer",
            modeTitle: item.mode === "layer"
              ? "Combat (Layer)"
              : item.mode === "replaceAll"
                ? "Combat (Replace All)"
                : "Combat (Replace Primary)"
          }));
          if (activation.length === 0 && combatSoundscapes.length === 0) return null;
          return {
            id: scene.id,
            name: scene.name,
            active: scene.active,
            soundscapes: activation,
            combatSoundscapes
          };
        })
        .filter(Boolean)
        .sort((a, b) => a.name.localeCompare(b.name));
    }

    if (partId === "mixer") {
      const tracks = AudioEngine.getActiveTracks();
      const activeStingers = AudioEngine.getActiveStingers();
      const primary = state.primaryId ? AudioManagerStore.getSoundscape(state.primaryId) : null;
      const layers = state.layerIds
        .map(id => AudioManagerStore.getSoundscape(id)?.name)
        .filter(Boolean);

      const parts = [];
      if (primary) parts.push(primary.name);
      if (layers.length) parts.push(`+ ${layers.join(", ")}`);

      context.activeSummary = parts.join(" ");
      context.tracks = tracks;
      context.activeStingers = activeStingers;
      context.hasAnyAudio = tracks.length > 0 || activeStingers.length > 0;
    }

    return context;
  }

  /* -------------------------------------------- */
  /*  Part DOM Listeners                          */
  /* -------------------------------------------- */

  /**
   * Attach listeners per-part so partial renders never stack duplicate listeners
   * on untouched parts.
   */
  _attachPartListeners(partId, htmlElement, options) {
    super._attachPartListeners(partId, htmlElement, options);

    const bindDebouncedSearch = (selector, prop, targetPart) => {
      const input = htmlElement.querySelector(selector);
      if (!input) return;
      const rerender = foundry.utils.debounce(pos => {
        if (!this.rendered) return;
        this.render({ parts: [targetPart] }).then(() => {
          const el = this.element?.querySelector(selector);
          if (el) {
            el.focus();
            if (pos != null) el.setSelectionRange(pos, pos);
          }
        });
      }, 120);
      input.addEventListener("input", ev => {
        this[prop] = ev.currentTarget.value;
        rerender(ev.currentTarget.selectionStart);
      });
    };

    if (partId === "tabs") {
      for (const tabEl of htmlElement.querySelectorAll('a.item[data-tab]')) {
        tabEl.addEventListener("dragstart", ev => {
          ev.dataTransfer.setData("text/plain", JSON.stringify({
            type: MACRO_DRAG_TYPE,
            kind: "tab",
            tab: ev.currentTarget.dataset.tab
          }));
        });
      }
    }

    if (partId === "soundscapes") {
      bindDebouncedSearch('input[name="soundscapeSearch"]', "searchQuery", "soundscapes");
      for (const card of htmlElement.querySelectorAll(".fam-card[data-soundscape-id]")) {
        card.addEventListener("dragstart", ev => {
          ev.dataTransfer.setData("text/plain", JSON.stringify({
            type: MACRO_DRAG_TYPE,
            kind: "soundscape",
            id: ev.currentTarget.dataset.soundscapeId
          }));
        });
      }
    }

    if (partId === "tracksets") {
      bindDebouncedSearch('input[name="trackSetSearch"]', "trackSetSearchQuery", "tracksets");
    }

    if (partId === "stingers") {
      bindDebouncedSearch('input[name="stingerSearch"]', "stingerSearchQuery", "stingers");
      bindDebouncedSearch('input[name="stingerLibrarySearch"]', "stingerLibrarySearch", "stingers");
      for (const tile of htmlElement.querySelectorAll(".fam-stinger-tile[data-stinger-id]")) {
        tile.addEventListener("dragstart", ev => {
          ev.dataTransfer.setData("text/plain", JSON.stringify({
            type: MACRO_DRAG_TYPE,
            kind: "stinger",
            id: ev.currentTarget.dataset.stingerId
          }));
        });
      }
    }

    if (partId === "mixer") {
      for (const slider of htmlElement.querySelectorAll(".fam-volume-slider")) {
        slider.addEventListener("input", ev => {
          const { playlistId, soundId, stingerEntryId } = ev.currentTarget.dataset;
          const sliderVal = Number(ev.currentTarget.value);
          const volume = sliderToVolume(sliderVal);
          if (stingerEntryId) {
            AudioEngine.setStingerTrackVolume(stingerEntryId, volume);
          } else {
            AudioEngine.setTrackVolume(playlistId, soundId, volume);
          }
          const pct = ev.currentTarget.nextElementSibling;
          if (pct?.classList.contains("fam-volume-pct")) {
            pct.textContent = `${Math.round(sliderVal * 100)}%`;
          }
        });
      }
    }

    if (partId === "automation") {
      htmlElement.querySelector('input[name="combatEnabled"]')?.addEventListener("change", ev => {
        AudioManagerStore.setCombatTrigger({ enabled: ev.currentTarget.checked });
      });
      htmlElement.querySelector('select[name="combatSoundscapeId"]')?.addEventListener("change", ev => {
        AudioManagerStore.setCombatTrigger({ soundscapeId: ev.currentTarget.value });
      });
      htmlElement.querySelector('select[name="combatMode"]')?.addEventListener("change", ev => {
        AudioManagerStore.setCombatTrigger({ mode: ev.currentTarget.value });
      });
      htmlElement.querySelector('input[name="combatRestoreOnEnd"]')?.addEventListener("change", ev => {
        AudioManagerStore.setCombatTrigger({ restoreOnEnd: ev.currentTarget.checked });
      });
    }
  }

  /* -------------------------------------------- */
  /*  Action Handlers                             */
  /* -------------------------------------------- */

  static #onSelectCategory(event, target) {
    this.selectedCategory = target.dataset.categoryId || "";
    this.render({ parts: ["soundscapes"] });
  }

  static async #onCreateCategory() {
    const defaultIcon = "fa-solid fa-folder";
    const iconButtons = ICON_CHOICES.map(ic => `
      <button type="button" class="fam-icon-choice ${ic.value === defaultIcon ? "active" : ""}"
              data-icon="${ic.value}" title="${ic.label}">
        <i class="${ic.value}"></i>
      </button>
    `).join("");

    const content = `
      <div class="fam-dialog-form">
        <div class="form-group">
          <label>${game.i18n.localize("FAM.Categories.Name")}</label>
          <input type="text" name="name" placeholder="e.g. Towns" required autofocus>
        </div>
        <div class="form-group">
          <label>${game.i18n.localize("FAM.Categories.Color")}</label>
          <input type="color" name="color" value="#6366f1">
        </div>
        <div class="fam-dialog-icon-field">
          <label>${game.i18n.localize("FAM.Categories.Icon")}</label>
          <input type="hidden" name="icon" value="${defaultIcon}">
          <div class="fam-icon-picker-grid">${iconButtons}</div>
        </div>
      </div>
    `;

    const result = await DialogV2.prompt({
      window: { title: game.i18n.localize("FAM.Categories.Add") },
      content,
      render: (event, dialog) => {
        const el = dialog.element;
        const hidden = el.querySelector('input[name="icon"]');
        for (const btn of el.querySelectorAll(".fam-icon-choice")) {
          btn.addEventListener("click", () => {
            el.querySelectorAll(".fam-icon-choice.active").forEach(b => b.classList.remove("active"));
            btn.classList.add("active");
            if (hidden) hidden.value = btn.dataset.icon;
          });
        }
      },
      ok: {
        label: game.i18n.localize("FAM.Common.Create"),
        callback: (event, button) => {
          const form = button.form;
          return {
            name: form.elements.name.value,
            icon: form.elements.icon.value,
            color: form.elements.color.value
          };
        }
      },
      rejectClose: false
    });

    if (result?.name?.trim()) {
      await AudioManagerStore.saveCategory(result);
    }
  }

  static async #onDeleteCategory(event, target) {
    const id = target.dataset.categoryId;
    const cat = AudioManagerStore.getCategories().find(c => c.id === id);
    if (!cat) return;

    const confirmed = await DialogV2.confirm({
      window: { title: game.i18n.localize("FAM.Categories.DeleteTitle") },
      content: `<p>${game.i18n.format("FAM.Categories.DeleteConfirm", { name: foundry.utils.escapeHTML(cat.name) })}</p>`
    });
    if (!confirmed) return;

    if (this.selectedCategory === id) this.selectedCategory = "";
    if (this.selectedStingerCategory === id) this.selectedStingerCategory = "";
    await AudioManagerStore.deleteCategory(id);
  }

  static #onCreateSoundscape() {
    new SoundscapeEditorApp(null).render({ force: true });
  }

  static #onEditSoundscape(event, target) {
    new SoundscapeEditorApp(target.dataset.soundscapeId).render({ force: true });
  }

  static async #onDeleteSoundscape(event, target) {
    const id = target.dataset.soundscapeId;
    const sc = AudioManagerStore.getSoundscape(id);
    if (!sc) return;

    const confirmed = await DialogV2.confirm({
      window: { title: game.i18n.localize("FAM.Soundscapes.DeleteTitle") },
      content: `<p>${game.i18n.format("FAM.Soundscapes.DeleteConfirm", { name: foundry.utils.escapeHTML(sc.name) })}</p>`
    });
    if (!confirmed) return;

    const state = AudioManagerStore.getRuntimeState();
    if (state.primaryId === id || state.layerIds.includes(id)) {
      await AudioEngine.stopSoundscape(id);
    }
    await AudioManagerStore.deleteSoundscape(id);
    ui.notifications.info(game.i18n.format("FAM.Notifications.Deleted", { name: sc.name }));
  }

  static async #onPlaySoundscape(event, target) {
    await AudioEngine.playSoundscape(target.dataset.soundscapeId);
  }

  static async #onStopSoundscape(event, target) {
    await AudioEngine.stopSoundscape(target.dataset.soundscapeId);
  }

  static async #onToggleLayer(event, target) {
    await AudioEngine.toggleLayer(target.dataset.soundscapeId);
  }

  static #onCreateTrackSet() {
    new TrackSetEditorApp(null).render({ force: true });
  }

  static #onEditTrackSet(event, target) {
    new TrackSetEditorApp(target.dataset.tracksetId).render({ force: true });
  }

  static async #onDeleteTrackSet(event, target) {
    const id = target.dataset.tracksetId;
    const ts = AudioManagerStore.getTrackSet(id);
    if (!ts) return;

    const confirmed = await DialogV2.confirm({
      window: { title: game.i18n.localize("FAM.TrackSets.DeleteTitle") },
      content: `<p>${game.i18n.format("FAM.TrackSets.DeleteConfirm", { name: foundry.utils.escapeHTML(ts.name) })}</p>`
    });
    if (!confirmed) return;

    await AudioManagerStore.deleteTrackSet(id);
    ui.notifications.info(game.i18n.format("FAM.Notifications.Deleted", { name: ts.name }));
  }

  static #onSelectStingerCategory(event, target) {
    this.selectedStingerCategory = target.dataset.categoryId || "";
    this.render({ parts: ["stingers"] });
  }

  static #onCreateStinger() {
    new StingerEditorApp(null).render({ force: true });
  }

  static #onCreateStingerFromTrack(event, target) {
    const { playlistId, soundId } = target.dataset;
    new StingerEditorApp(null, { playlistId, soundId }).render({ force: true });
  }

  static #onEditStinger(event, target) {
    new StingerEditorApp(target.dataset.stingerId).render({ force: true });
  }

  static async #onDeleteStinger(event, target) {
    const id = target.dataset.stingerId;
    const st = AudioManagerStore.getStinger(id);
    if (!st) return;

    const confirmed = await DialogV2.confirm({
      window: { title: game.i18n.localize("FAM.Stingers.DeleteTitle") },
      content: `<p>${game.i18n.format("FAM.Stingers.DeleteConfirm", { name: foundry.utils.escapeHTML(st.name) })}</p>`
    });
    if (!confirmed) return;

    await AudioManagerStore.deleteStinger(id);
    ui.notifications.info(game.i18n.format("FAM.Notifications.Deleted", { name: st.name }));
  }

  static #onPlayStinger(event, target) {
    AudioEngine.playStinger(target.dataset.stingerId);
  }

  static #onAddSceneTrigger() {
    const soundscapes = AudioManagerStore.getSoundscapes();
    if (soundscapes.length === 0) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.NeedSoundscape"));
      return;
    }
    new SceneTriggerEditorApp(null).render({ force: true });
  }

  static #onEditSceneTrigger(event, target) {
    const sceneId = target.dataset.sceneId;
    if (sceneId) new SceneTriggerEditorApp(sceneId).render({ force: true });
  }

  static async #onRemoveSceneTrigger(event, target) {
    const sceneId = target.dataset.sceneId;
    if (sceneId) await AudioManagerStore.setSceneTrigger(sceneId, []);
  }

  static async #onToggleTrackMute(event, target) {
    await AudioEngine.toggleTrackMute(target.dataset.playlistId, target.dataset.soundId);
  }

  static async #onNextTrackInSet(event, target) {
    await AudioEngine.advanceTrackSetForSound(target.dataset.playlistId, target.dataset.soundId);
  }

  static async #onStopTrack(event, target) {
    await AudioEngine.stopTrack(target.dataset.playlistId, target.dataset.soundId);
  }

  static #onToggleStingerMute(event, target) {
    AudioEngine.toggleStingerTrackMute(target.dataset.stingerEntryId);
  }

  static #onStopStingerTrack(event, target) {
    AudioEngine.stopStingerTrack(target.dataset.stingerEntryId);
  }

  static async #onStopAll() {
    await AudioEngine.stopAll();
  }
}
