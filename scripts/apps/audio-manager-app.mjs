import { HOOKS, ICON_CHOICES, MODULE_ID } from "../constants.mjs";
import { AudioEngine } from "../engine.mjs";
import { MACRO_DRAG_TYPE } from "../macros.mjs";
import { AudioManagerStore } from "../store.mjs";
import { attachTagAutocomplete, buildAudioLibrary, probeMissingTrackDurations, sliderToVolume, suggestIconForName, volumeToPercent, volumeToSlider } from "../utils.mjs";
import { SceneTriggerEditorApp } from "./scene-trigger-editor-app.mjs";
import { SoundscapeEditorApp } from "./soundscape-editor-app.mjs";
import { StingerEditorApp } from "./stinger-editor-app.mjs";
import { TrackSetEditorApp } from "./trackset-editor-app.mjs";

const { ApplicationV2, DialogV2, HandlebarsApplicationMixin } = foundry.applications.api;
const TRACKSET_DRAG_MIME = "application/x-fam-trackset-id";
const STINGER_DRAG_MIME = "application/x-fam-stinger-id";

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
    this.addingTagSoundscapeId = null;
    this.trackSetSearchQuery = "";
    this.editMode = false;
    this.trackSetLibraryOpen = false;
    this.trackSetLibrarySearch = "";
    this.openLibraryPlaylistIds = new Set();
    this.addingTagTrackSetId = null;
    this.selectedStingerCategory = "";
    this.stingerSearchQuery = "";
    this.stingerLibrarySearch = "";
    this.stingerLibraryOpen = false;
    this.stingerShortOnly = true;
    this.mixerCollapsed = false;
    this.mixerExpanded = false;
    this.importSource = "data";
    this.importFolderPath = "";
    this.importSubfolders = [];
    this.importSubfolderFilter = "";
    this.importSubfoldersOpen = false;
    this.importPlaylistMode = "folder";
    this.importCustomPlaylistName = "";
    this.importBulkChannel = "music";
    this.importBoardMode = "none";
    this.importBoardCategoryId = "";
    this.importFiles = [];
    this.importBusy = false;
    this.importTruncated = false;
    this.importStatusLabel = "";
    this.#shiftHeld = false;
    this.#shiftListeners = null;
    this.#hookIds = [];
  }

  #shiftHeld;
  #shiftListeners;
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
      startAddTag: AudioManagerApp.#onStartAddTag,
      removeCardTag: AudioManagerApp.#onRemoveCardTag,
      filterSoundscapeByTag: AudioManagerApp.#onFilterSoundscapeByTag,
      clearSoundscapeFilters: AudioManagerApp.#onClearSoundscapeFilters,
      toggleEditMode: AudioManagerApp.#onToggleEditMode,
      toggleTrackSetLibrary: AudioManagerApp.#onToggleTrackSetLibrary,
      quickAddTrackAsSet: AudioManagerApp.#onQuickAddTrackAsSet,
      quickAddPlaylistAsSet: AudioManagerApp.#onQuickAddPlaylistAsSet,
      previewLibraryTrack: AudioManagerApp.#onPreviewLibraryTrack,
      startAddTrackSetTag: AudioManagerApp.#onStartAddTrackSetTag,
      removeTrackSetTag: AudioManagerApp.#onRemoveTrackSetTag,
      filterTrackSetByTag: AudioManagerApp.#onFilterTrackSetByTag,
      playTrackSet: AudioManagerApp.#onPlayTrackSet,
      toggleTrackSetLayer: AudioManagerApp.#onToggleTrackSetLayer,
      stopTrackSet: AudioManagerApp.#onStopTrackSet,
      clearTrackSetFilters: AudioManagerApp.#onClearTrackSetFilters,
      clearStingerFilters: AudioManagerApp.#onClearStingerFilters,
      createCategory: AudioManagerApp.#onCreateCategory,
      manageCategories: AudioManagerApp.#onManageCategories,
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
      filterStingerByTag: AudioManagerApp.#onFilterStingerByTag,
      toggleStingerLibrary: AudioManagerApp.#onToggleStingerLibrary,
      createStinger: AudioManagerApp.#onCreateStinger,
      createStingerFromTrack: AudioManagerApp.#onCreateStingerFromTrack,
      editStinger: AudioManagerApp.#onEditStinger,
      deleteStinger: AudioManagerApp.#onDeleteStinger,
      playStinger: AudioManagerApp.#onPlayStinger,
      stopStinger: AudioManagerApp.#onStopStinger,
      addSceneTrigger: AudioManagerApp.#onAddSceneTrigger,
      editSceneTrigger: AudioManagerApp.#onEditSceneTrigger,
      removeSceneTrigger: AudioManagerApp.#onRemoveSceneTrigger,
      editDefaultCombatTrigger: AudioManagerApp.#onEditDefaultCombatTrigger,
      browseImportFolder: AudioManagerApp.#onBrowseImportFolder,
      filterImportSubfolder: AudioManagerApp.#onFilterImportSubfolder,
      rescanImportFolder: AudioManagerApp.#onRescanImportFolder,
      uploadImportFiles: AudioManagerApp.#onUploadImportFiles,
      previewImportFile: AudioManagerApp.#onPreviewImportFile,
      runImport: AudioManagerApp.#onRunImport,
      saveCurrentMix: AudioManagerApp.#onSaveCurrentMix,
      toggleMixerCollapse: AudioManagerApp.#onToggleMixerCollapse,
      toggleMixerExpand: AudioManagerApp.#onToggleMixerExpand,
      showHelp: AudioManagerApp.#onShowHelp,
      toggleTrackMute: AudioManagerApp.#onToggleTrackMute,
      nextTrackInSet: AudioManagerApp.#onNextTrackInSet,
      stopTrack: AudioManagerApp.#onStopTrack,
      toggleStingerMute: AudioManagerApp.#onToggleStingerMute,
      stopStingerTrack: AudioManagerApp.#onStopStingerTrack,
      stopAll: AudioManagerApp.#onStopAll,
      resumeLastMix: AudioManagerApp.#onResumeLastMix
    }
  };

  static TABS = {
    primary: {
      tabs: [
        { id: "tracksets", icon: "fa-solid fa-sliders", label: "FAM.Tabs.TrackSets" },
        { id: "soundscapes", icon: "fa-solid fa-layer-group", label: "FAM.Tabs.Soundscapes" },
        { id: "stingers", icon: "fa-solid fa-bolt", label: "FAM.Tabs.Stingers" },
        { id: "automation", icon: "fa-solid fa-wand-magic-sparkles", label: "FAM.Tabs.Automation" },
        { id: "import", icon: "fa-solid fa-file-import", label: "FAM.Tabs.Import" }
      ],
      initial: "tracksets"
    }
  };

  static PARTS = {
    tabs: {
      template: `modules/${MODULE_ID}/templates/manager-tabs.hbs`
    },
    tracksets: {
      template: `modules/${MODULE_ID}/templates/tab-tracksets.hbs`,
      scrollable: [".fam-scroll-area", ".fam-col-scroll"]
    },
    soundscapes: {
      template: `modules/${MODULE_ID}/templates/tab-soundscapes.hbs`,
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
    import: {
      template: `modules/${MODULE_ID}/templates/tab-import.hbs`,
      scrollable: [".fam-import-list"]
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
      if (this.rendered) this.render({ parts: ["mixer", "tracksets", "soundscapes", "stingers", "import"] });
    };
    const refreshLibraries = () => {
      if (this.rendered) this.render({ parts: ["soundscapes", "tracksets", "stingers", "import", "mixer"] });
    };
    const onUpdatePlaylistSound = (sound, changed) => {
      if (!this.rendered) return;
      const keys = Object.keys(changed).filter(k => k !== "_id");
      // Avoid replacing the mixer DOM while dragging a volume slider
      if (keys.length === 1 && keys[0] === "volume") {
        this.#syncMixerSoundVolume(sound);
        return;
      }
      if ("playing" in changed && !changed.playing) {
        AudioEngine.reconcileRuntimeState();
      }
      refreshMixer();
    };
    const onUpdatePlaylist = (playlist, changed) => {
      if (!this.rendered) return;
      if ("playing" in changed && !changed.playing) {
        AudioEngine.reconcileRuntimeState();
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
      ["updatePlaylist", Hooks.on("updatePlaylist", onUpdatePlaylist)],
      ["updatePlaylistSound", Hooks.on("updatePlaylistSound", onUpdatePlaylistSound)],
      ["createPlaylist", Hooks.on("createPlaylist", refreshLibraries)],
      ["deletePlaylist", Hooks.on("deletePlaylist", refreshLibraries)],
      ["createPlaylistSound", Hooks.on("createPlaylistSound", refreshLibraries)],
      ["deletePlaylistSound", Hooks.on("deletePlaylistSound", refreshLibraries)],
      ["createScene", Hooks.on("createScene", () => this.rendered && this.render({ parts: ["automation"] }))],
      ["deleteScene", Hooks.on("deleteScene", () => this.rendered && this.render({ parts: ["automation"] }))],
      ["updateScene", Hooks.on("updateScene", onUpdateScene)]
    ];

    const onKeyDown = ev => {
      if (ev.key === "Shift") this.#setShiftHeld(true);
      if (ev.key === "/" && !ev.ctrlKey && !ev.metaKey && !ev.altKey && this.rendered && !this.minimized) {
        if (ui.activeWindow !== this && !this.element?.contains(document.activeElement)) return;
        const tag = ev.target?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || ev.target?.isContentEditable) return;
        const activePane = this.element?.querySelector(".fam-tab-pane.active");
        const search = activePane?.querySelector("input.fam-search");
        if (search) {
          ev.preventDefault();
          search.focus();
          search.select();
        }
      }
    };
    const onKeyUp = ev => {
      if (ev.key === "Shift") this.#setShiftHeld(false);
    };
    const onBlur = () => this.#setShiftHeld(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    this.#shiftListeners = { onKeyDown, onKeyUp, onBlur };
  }

  #setShiftHeld(held) {
    const next = Boolean(held);
    if (this.#shiftHeld === next && this.element?.classList.contains("is-shift-held") === next) return;
    this.#shiftHeld = next;
    this.#syncShiftPlayLabels();
  }

  #syncShiftPlayLabels() {
    if (!this.element) return;
    this.element.classList.toggle("is-shift-held", this.#shiftHeld);
    for (const span of this.element.querySelectorAll(".fam-play-label[data-label-shift]")) {
      span.textContent = this.#shiftHeld
        ? (span.dataset.labelShift || span.dataset.labelDefault)
        : (span.dataset.labelDefault || span.textContent);
    }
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
    AudioEngine.stopLibraryTrackPreview();
    for (const [name, id] of this.#hookIds) Hooks.off(name, id);
    this.#hookIds = [];
    if (this.#shiftListeners) {
      window.removeEventListener("keydown", this.#shiftListeners.onKeyDown);
      window.removeEventListener("keyup", this.#shiftListeners.onKeyUp);
      window.removeEventListener("blur", this.#shiftListeners.onBlur);
      this.#shiftListeners = null;
    }
    this.#shiftHeld = false;
    return super._onClose(options);
  }

  changeTab(tab, group, options) {
    if (this.editMode && group === "primary" && tab !== this.tabGroups?.primary) {
      this.editMode = false;
      this.addingTagTrackSetId = null;
      this.addingTagSoundscapeId = null;
      super.changeTab(tab, group, options);
      this.render({ parts: ["tracksets", "soundscapes", "stingers"] });
      return;
    }
    return super.changeTab(tab, group, options);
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
    const soundscapeCategories = AudioManagerStore.getCategories("soundscape");
    const stingerCategories = AudioManagerStore.getCategories("stinger");
    const allCategories = AudioManagerStore.getCategories();
    const catMap = new Map(allCategories.map(c => [c.id, c]));
    const state = AudioManagerStore.getRuntimeState();
    const activeTrackSetSet = new Set(state.activeTrackSetIds ?? []);

    if (partId === "tracksets") {
      context.tab = context.tabs.tracksets;
      context.trackSetSearchQuery = this.trackSetSearchQuery;
      context.trackSetLibraryOpen = this.trackSetLibraryOpen;
      context.trackSetLibrarySearch = this.trackSetLibrarySearch;
      context.hasLibraryPlaylists = game.playlists.contents.length > 0;
      context.hasActiveFilters = Boolean(this.trackSetSearchQuery.trim());
      context.libraryPlaylists = this.trackSetLibraryOpen
        ? buildAudioLibrary(this.trackSetLibrarySearch, {
            includeEmptyPlaylists: false,
            previewKey: AudioEngine.libraryPreviewKey
          }).map(pl => ({
            ...pl,
            isOpen: pl.isOpen || this.openLibraryPlaylistIds.has(pl.id)
          }))
        : [];

      const allSets = AudioManagerStore.getTrackSets();
      const allSoundscapes = AudioManagerStore.getSoundscapes();
      const tsMap = new Map(allSets.map(ts => [ts.id, ts]));
      // Hide preset-only (one-off Soundscape) Track Sets from the Mixing Board unless actively playing
      const boardSets = allSets.filter(ts => !ts.presetOnly || activeTrackSetSet.has(ts.id));
      context.hasAnyTrackSets = boardSets.length > 0;

      const q = this.trackSetSearchQuery.trim().toLowerCase().replace(/^#/, "");

      // Track which categories currently have active Track Sets playing (for Swap vs. Play clarity)
      const activeNamesByCategory = new Map();
      for (const activeId of activeTrackSetSet) {
        const activeTs = tsMap.get(activeId);
        if (!activeTs?.categoryId) continue;
        if (!activeNamesByCategory.has(activeTs.categoryId)) activeNamesByCategory.set(activeTs.categoryId, []);
        activeNamesByCategory.get(activeTs.categoryId).push(activeTs.name);
      }

      const mapped = boardSets
        .filter(ts => {
          if (!q) return true;
          const inName = ts.name.toLowerCase().includes(q);
          const inTags = (ts.tags ?? []).some(t => t.includes(q));
          return inName || inTags;
        })
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(ts => {
          const cat = catMap.get(ts.categoryId);
          const categoryName = cat?.name ?? game.i18n.localize("FAM.Categories.Uncategorized");
          const usageCount = allSoundscapes.filter(sc =>
            (sc.items ?? []).some(i => i.type === "trackset" && i.trackSetId === ts.id)
          ).length;
          let hasMissing = (ts.tracks?.length ?? 0) === 0;
          for (const t of ts.tracks ?? []) {
            if (!game.playlists.get(t.playlistId)?.sounds.get(t.soundId)) {
              hasMissing = true;
              break;
            }
          }
          const isPlaying = activeTrackSetSet.has(ts.id);
          const activeInSameCat = (!isPlaying && ts.categoryId)
            ? (activeNamesByCategory.get(ts.categoryId) ?? [])
            : [];
          const willReplaceCategory = activeInSameCat.length > 0;
          const playLabel = willReplaceCategory
            ? game.i18n.localize("FAM.TrackSets.Swap")
            : game.i18n.localize("FAM.Soundscapes.Play");
          const playTooltip = willReplaceCategory
            ? game.i18n.format("FAM.TrackSets.SwapTooltip", {
                active: activeInSameCat.join(", "),
                category: categoryName
              })
            : game.i18n.localize("FAM.TrackSets.PlayTooltip");

          return {
            ...ts,
            isShuffle: ts.mode !== "sequential",
            hasMissing,
            isPlaying,
            willReplaceCategory,
            playLabel,
            playTooltip,
            categoryName,
            categoryIcon: cat?.icon ?? "fa-solid fa-music",
            categoryColor: cat?.color ?? "#64748b",
            trackSummary: game.i18n.format("FAM.TrackSets.TrackCount", { count: ts.tracks?.length ?? 0 }),
            isPresetOnly: Boolean(ts.presetOnly),
            isAddingTag: this.addingTagTrackSetId === ts.id
          };
        });

      context.trackSets = mapped;
      context.editMode = this.editMode;
      context.showColumnTags = this.editMode || Boolean(this.trackSetSearchQuery.trim()) || Boolean(this.addingTagTrackSetId);

      const columns = [];
      const isSearching = Boolean(q);
      for (const cat of soundscapeCategories) {
        const items = mapped.filter(ts => ts.categoryId === cat.id);
        if (isSearching && items.length === 0) continue;
        columns.push({
          id: cat.id,
          name: cat.name,
          icon: cat.icon,
          color: cat.color,
          items
        });
      }
      const scCatIds = new Set(soundscapeCategories.map(c => c.id));
      const uncategorized = mapped.filter(ts => !ts.categoryId || !scCatIds.has(ts.categoryId));
      if (uncategorized.length > 0) {
        columns.push({
          id: "",
          name: game.i18n.localize("FAM.Categories.Uncategorized"),
          icon: "fa-solid fa-folder",
          color: "#64748b",
          items: uncategorized
        });
      }
      context.categoryColumns = columns;

      // Surface matching Soundscape presets right on the Mixing Board when searching
      context.matchingSoundscapes = q
        ? allSoundscapes
            .map(sc => {
              const derived = AudioManagerStore.getSoundscapeDerivedMeta(sc, { trackSetMap: tsMap, catMap });
              const inName = sc.name.toLowerCase().includes(q);
              const inTags = derived.allTags.some(t => t.includes(q));
              const inSets = derived.trackSetNames.some(n => n.toLowerCase().includes(q));
              if (!inName && !inTags && !inSets) return null;
              const scTsIds = (sc.items ?? []).filter(i => i.trackSetId).map(i => i.trackSetId);
              return {
                id: sc.id,
                name: sc.name,
                categories: derived.categories,
                trackSetSummary: derived.trackSetNames.join(" · "),
                isActive: scTsIds.length > 0 && scTsIds.every(id => activeTrackSetSet.has(id))
              };
            })
            .filter(Boolean)
        : [];
    }

    if (partId === "soundscapes") {
      context.tab = context.tabs.soundscapes;
      context.editMode = this.editMode;
      context.searchQuery = this.searchQuery;
      context.selectedCategory = this.selectedCategory;
      context.hasActiveFilters = Boolean(this.selectedCategory || this.searchQuery.trim());
      context.categories = soundscapeCategories.map(c => ({
        ...c,
        active: c.id === this.selectedCategory
      }));

      const all = AudioManagerStore.getSoundscapes();
      const tsMap = new Map(AudioManagerStore.getTrackSets().map(ts => [ts.id, ts]));
      context.hasAnySoundscapes = all.length > 0;
      const q = this.searchQuery.trim().toLowerCase().replace(/^#/, "");

      context.soundscapes = all
        .map(sc => {
          const derived = AudioManagerStore.getSoundscapeDerivedMeta(sc, { trackSetMap: tsMap, catMap });
          if (this.selectedCategory && !derived.categoryIds.includes(this.selectedCategory)) return null;
          if (q) {
            const inName = sc.name.toLowerCase().includes(q);
            const inTags = derived.allTags.some(t => t.includes(q));
            const inSets = derived.trackSetNames.some(n => n.toLowerCase().includes(q));
            if (!inName && !inTags && !inSets) return null;
          }
          const scTsIds = (sc.items ?? []).filter(i => i.trackSetId).map(i => i.trackSetId);
          return {
            ...sc,
            inheritedCategories: derived.categories,
            ownTags: derived.ownTags,
            inheritedTags: derived.inheritedTags,
            trackSetSummary: derived.trackSetNames.join(" · ") || game.i18n.format("FAM.Soundscapes.TrackCount", { count: 0 }),
            hasMissing: derived.hasMissing,
            isActive: scTsIds.length > 0 && scTsIds.every(id => activeTrackSetSet.has(id)),
            isAddingTag: this.addingTagSoundscapeId === sc.id
          };
        })
        .filter(Boolean);
    }

    if (partId === "stingers") {
      context.tab = context.tabs.stingers;
      context.editMode = this.editMode;
      context.stingerSearchQuery = this.stingerSearchQuery;
      context.stingerLibrarySearch = this.stingerLibrarySearch;
      context.stingerLibraryOpen = this.stingerLibraryOpen;
      context.stingerShortOnly = this.stingerShortOnly;
      context.hasActiveFilters = Boolean(this.selectedStingerCategory || this.stingerSearchQuery.trim());
      context.hasLibraryPlaylists = game.playlists.contents.length > 0;
      context.selectedStingerCategory = this.selectedStingerCategory;
      context.stingerCategories = stingerCategories.map(c => ({
        ...c,
        active: c.id === this.selectedStingerCategory
      }));

      // Collapsible audio library drawer (probing durations lazily when short-only filter is active)
      if (this.stingerLibraryOpen && this.stingerShortOnly) {
        probeMissingTrackDurations(() => {
          if (this.rendered && this.stingerLibraryOpen) this.render({ parts: ["stingers"] });
        });
      }
      const addedStingerSounds = new Set();
      for (const st of AudioManagerStore.getStingers()) {
        if (st.tracks?.length === 1) {
          addedStingerSounds.add(`${st.tracks[0].playlistId}:${st.tracks[0].soundId}`);
        }
      }
      context.libraryPlaylists = this.stingerLibraryOpen
        ? buildAudioLibrary(this.stingerLibrarySearch, {
            maxDurationSec: this.stingerShortOnly ? 60 : null,
            addedSounds: addedStingerSounds,
            previewKey: AudioEngine.libraryPreviewKey
          }).map(pl => ({
            ...pl,
            isOpen: pl.isOpen || this.openLibraryPlaylistIds.has(pl.id)
          }))
        : [];

      // Active/pending playback state per stinger ID
      const activeStingers = AudioEngine.getActiveStingers();
      const playingIds = new Set();
      const pendingIds = new Set();
      for (const entry of activeStingers) {
        if (!entry.stingerId) continue;
        if (entry.pending) pendingIds.add(entry.stingerId);
        else playingIds.add(entry.stingerId);
      }

      // Right-hand stinger soundboard
      const all = AudioManagerStore.getStingers();
      context.hasAnyStingers = all.length > 0;
      const q = this.stingerSearchQuery.trim().toLowerCase().replace(/^#/, "");

      context.showStingerTags = this.editMode || Boolean(this.stingerSearchQuery.trim());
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
          const hasMissing = trackCount === 0 || (st.tracks ?? []).some(tr => {
            const soundDoc = game.playlists.get(tr.playlistId)?.sounds.get(tr.soundId);
            return !soundDoc?.path;
          });
          const isPlaying = playingIds.has(st.id);
          const isPending = !isPlaying && pendingIds.has(st.id);
          const channelKey = st.channel === "environment"
            ? "FAM.Stingers.ChannelEnvironment"
            : st.channel === "music"
              ? "FAM.Stingers.ChannelMusic"
              : "FAM.Stingers.ChannelInterface";
          const channelLabel = game.i18n.localize(channelKey);
          const metaLabel = trackCount > 1
            ? `${trackCount} tracks · ${channelLabel}`
            : `${volumeToPercent(firstVol)}% · ${channelLabel}`;
          const cat = st.categoryId ? catMap.get(st.categoryId) : null;
          return {
            ...st,
            categoryName: cat?.name ?? "",
            categoryIcon: cat?.icon ?? "",
            categoryColor: cat?.color ?? "#64748b",
            metaLabel,
            hasMissing,
            isPlaying,
            isPending
          };
        });
    }

    if (partId === "automation") {
      context.tab = context.tabs.automation;
      const triggers = AudioManagerStore.getTriggers();
      const trackSets = AudioManagerStore.getTrackSets().sort((a, b) => a.name.localeCompare(b.name));
      const soundscapes = AudioManagerStore.getSoundscapes();
      const tsMap = new Map(trackSets.map(ts => [ts.id, ts]));
      const scMap = new Map(soundscapes.map(sc => [sc.id, sc]));
      const resolveLabel = id => tsMap.get(id)?.name ?? scMap.get(id)?.name ?? game.i18n.localize("FAM.Common.Missing");

      const globalCombatItems = (triggers.combat.items ?? []).map(item => ({
        id: item.id,
        name: resolveLabel(item.id),
        isLayer: item.mode === "layer",
        modePrefix: item.mode === "layer" ? "+ " : item.mode === "replaceAll" ? "All: " : "",
        modeTitle: game.i18n.localize(
          item.mode === "layer"
            ? "FAM.Automation.CombatPillLayer"
            : item.mode === "replaceAll"
              ? "FAM.Automation.CombatPillReplaceAll"
              : "FAM.Automation.CombatPillReplaceCategory"
        )
      }));

      context.combat = {
        ...triggers.combat,
        items: globalCombatItems,
        enabledWithoutSoundscape: Boolean(triggers.combat.enabled && globalCombatItems.length === 0)
      };

      // Only list scenes that have configured triggers (activation and/or per-scene combat)
      context.configuredScenes = Object.entries(triggers.scenes ?? {})
        .map(([sceneId, cfg]) => {
          const scene = game.scenes.get(sceneId);
          if (!scene) return null;
          const activation = (cfg?.activation ?? []).map(id => {
            const ts = tsMap.get(id);
            const cat = ts ? catMap.get(ts.categoryId) : null;
            return {
              id,
              name: resolveLabel(id),
              categoryColor: cat?.color ?? "#3b82f6",
              categoryIcon: cat?.icon ?? "fa-solid fa-music"
            };
          });
          const combatSoundscapes = (cfg?.combat?.items ?? []).map(item => ({
            id: item.id,
            name: resolveLabel(item.id),
            isLayer: item.mode === "layer",
            modePrefix: item.mode === "layer" ? "+ " : item.mode === "replaceAll" ? "All: " : "",
            modeTitle: game.i18n.localize(
              item.mode === "layer"
                ? "FAM.Automation.CombatPillLayer"
                : item.mode === "replaceAll"
                  ? "FAM.Automation.CombatPillReplaceAll"
                  : "FAM.Automation.CombatPillReplaceCategory"
            )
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

    if (partId === "import") {
      context.tab = context.tabs.import;
      if (!this.importBoardCategoryId && soundscapeCategories.length > 0) {
        this.importBoardCategoryId = soundscapeCategories[0].id;
      }

      const existingPlaylists = game.playlists.contents
        .map(pl => ({
          id: pl.id,
          name: pl.name,
          selected: this.importPlaylistMode === `pl:${pl.id}`
        }))
        .sort((a, b) => a.name.localeCompare(b.name));

      const previewKey = AudioEngine.libraryPreviewKey;
      const filterPrefix = this.importSubfolderFilter
        ? `${String(this.importSubfolderFilter).replace(/\/+$/, "")}/`
        : "";
      const normPath = p => {
        try { return decodeURIComponent(String(p || "")); }
        catch { return String(p || ""); }
      };
      const normFilterPrefix = filterPrefix ? normPath(filterPrefix) : "";

      const files = this.importFiles
        .map((f, index) => {
          if (normFilterPrefix && !normPath(f.path).startsWith(normFilterPrefix)) return null;
          const targetPlName = this.#resolveImportTargetPlaylistName(f);
          const alreadyImported = this.#isFileAlreadyInTargetPlaylist(f, targetPlName);
          return {
            ...f,
            index,
            targetPlaylistName: targetPlName,
            alreadyImported,
            isPreviewing: previewKey === `file:${f.path}`,
            isMusic: f.channel === "music",
            isEnvironment: f.channel === "environment",
            isInterface: f.channel === "interface"
          };
        })
        .filter(Boolean)
        .sort((a, b) => {
          if (a.alreadyImported !== b.alreadyImported) return a.alreadyImported ? 1 : -1;
          return a.index - b.index;
        });

      const selectableFiles = files.filter(f => !f.alreadyImported);
      const selectedCount = selectableFiles.filter(f => f.selected).length;
      context.importFolderPath = this.importFolderPath;
      context.importSubfolderFilter = this.importSubfolderFilter;
      context.importSubfolders = this.importSubfolders.map(sub => ({
        ...sub,
        active: sub.path === this.importSubfolderFilter
      }));
      context.importSubfoldersOpen = this.importSubfoldersOpen;
      context.importPlaylistMode = this.importPlaylistMode;
      context.importCustomPlaylistName = this.importCustomPlaylistName;
      context.importBulkChannel = this.importBulkChannel;
      context.importBoardMode = this.importBoardMode;
      context.importBusy = this.importBusy;
      context.importTruncated = this.importTruncated;
      context.importStatusLabel = this.importStatusLabel;
      context.isModeFolder = this.importPlaylistMode === "folder";
      context.isModeDefault = this.importPlaylistMode === "default";
      context.isModeCustom = this.importPlaylistMode === "custom";
      context.isChannelMusic = this.importBulkChannel === "music";
      context.isChannelEnvironment = this.importBulkChannel === "environment";
      context.isChannelInterface = this.importBulkChannel === "interface";
      context.isBoardNone = this.importBoardMode === "none";
      context.isBoardOneSet = this.importBoardMode === "oneSet";
      context.isBoardEachTrack = this.importBoardMode === "eachTrack";
      context.existingPlaylists = existingPlaylists;
      context.boardCategories = soundscapeCategories.map(c => ({
        id: c.id,
        name: c.name,
        selected: c.id === this.importBoardCategoryId
      }));
      context.importFiles = files;
      context.hasAnyImportFiles = this.importFiles.length > 0;
      context.allSelected = selectableFiles.length > 0 && selectedCount === selectableFiles.length;
      context.selectedCount = selectedCount;
      context.canImport = !this.importBusy && selectedCount > 0;
      context.selectedSummary = game.i18n.format("FAM.Import.SelectedCount", {
        selected: selectedCount,
        total: selectableFiles.length
      });
      context.importButtonLabel = game.i18n.format("FAM.Import.ImportButton", { count: selectedCount });
    }

    if (partId === "mixer") {
      const tracks = AudioEngine.getActiveTracks();
      const activeStingers = AudioEngine.getActiveStingers().map(sfx => {
        const channelKey = sfx.channel === "environment"
          ? "FAM.Stingers.ChannelEnvironment"
          : sfx.channel === "music"
            ? "FAM.Stingers.ChannelMusic"
            : "FAM.Stingers.ChannelInterface";
        return { ...sfx, channelLabel: game.i18n.localize(channelKey) };
      });
      const activeTrackSets = (state.activeTrackSetIds ?? [])
        .map(id => AudioManagerStore.getTrackSet(id))
        .filter(Boolean)
        .map(ts => {
          const cat = catMap.get(ts.categoryId);
          return {
            id: ts.id,
            name: ts.name,
            categoryName: cat?.name ?? "",
            categoryColor: cat?.color ?? "#64748b",
            categoryIcon: cat?.icon ?? "fa-solid fa-music",
            ts
          };
        });

      context.activeTrackSets = activeTrackSets;
      context.canSaveMix = activeTrackSets.length > 0;

      // Group active tracks by owning Track Set -> Other Playlists
      const assignedKeys = new Set();
      const trackGroups = [];

      for (const ats of activeTrackSets) {
        const tsTrackKeys = new Set((ats.ts.tracks ?? []).map(t => `${t.playlistId}:${t.soundId}`));
        const groupTracks = tracks.filter(t => !assignedKeys.has(t.key) && tsTrackKeys.has(t.key));
        if (groupTracks.length > 0) {
          for (const t of groupTracks) assignedKeys.add(t.key);
          trackGroups.push({
            isTrackSet: true,
            label: ats.name,
            categoryName: ats.categoryName,
            categoryColor: ats.categoryColor,
            icon: ats.categoryIcon,
            tracks: groupTracks
          });
        }
      }

      const otherTracks = tracks.filter(t => !assignedKeys.has(t.key));
      if (otherTracks.length > 0) {
        trackGroups.push({
          isTrackSet: false,
          label: trackGroups.length > 0
            ? game.i18n.localize("FAM.Mixer.SectionOtherPlaylists")
            : (activeStingers.length > 0 ? game.i18n.localize("FAM.Mixer.SectionSoundscapes") : ""),
          categoryName: "",
          categoryColor: "",
          icon: "fa-solid fa-list-music",
          tracks: otherTracks
        });
      }

      context.trackGroups = trackGroups;
      context.tracks = tracks;
      context.activeStingers = activeStingers;
      context.hasAnyAudio = tracks.length > 0 || activeStingers.length > 0;
      context.canResumeLastMix = !context.hasAnyAudio && AudioEngine.hasLastStoppedMix();
      context.mixerCollapsed = this.mixerCollapsed;
      context.mixerExpanded = this.mixerExpanded;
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
      input.addEventListener("keydown", ev => {
        if (ev.key !== "Escape") return;
        ev.preventDefault();
        ev.stopPropagation();
        if (ev.currentTarget.value) {
          ev.currentTarget.value = "";
          this[prop] = "";
          this.render({ parts: [targetPart] }).then(() => {
            this.element?.querySelector(selector)?.focus();
          });
        } else {
          ev.currentTarget.blur();
        }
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
        tabEl.addEventListener("keydown", ev => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            this.changeTab(ev.currentTarget.dataset.tab, ev.currentTarget.dataset.group || "primary");
          }
        });
      }
    }

    if (partId === "tracksets") {
      this.#syncShiftPlayLabels();

      bindDebouncedSearch('input[name="trackSetSearch"]', "trackSetSearchQuery", "tracksets");
      bindDebouncedSearch('input[name="trackSetLibrarySearch"]', "trackSetLibrarySearch", "tracksets");
      for (const details of htmlElement.querySelectorAll("details.fam-lib-playlist[data-playlist-id]")) {
        details.addEventListener("toggle", ev => {
          const plId = ev.currentTarget.dataset.playlistId;
          if (!plId) return;
          if (ev.currentTarget.open) this.openLibraryPlaylistIds.add(plId);
          else this.openLibraryPlaylistIds.delete(plId);
        });
      }

      for (const el of htmlElement.querySelectorAll('[draggable="true"][data-trackset-id]')) {
        el.addEventListener("dragstart", ev => {
          const tsId = ev.currentTarget.dataset.tracksetId;
          ev.dataTransfer.setData(TRACKSET_DRAG_MIME, tsId);
          ev.dataTransfer.setData("text/plain", JSON.stringify({
            type: MACRO_DRAG_TYPE,
            kind: "trackset",
            id: tsId
          }));
        });
      }

      for (const dropEl of htmlElement.querySelectorAll(".fam-cat-column[data-category-id]")) {
        const targetCatId = dropEl.dataset.categoryId ?? "";
        dropEl.addEventListener("dragover", ev => {
          if (!ev.dataTransfer.types.includes(TRACKSET_DRAG_MIME)) return;
          ev.preventDefault();
          ev.dataTransfer.dropEffect = "move";
          dropEl.classList.add("is-dragover");
        });
        dropEl.addEventListener("dragleave", ev => {
          if (!dropEl.contains(ev.relatedTarget)) dropEl.classList.remove("is-dragover");
        });
        dropEl.addEventListener("drop", async ev => {
          if (!ev.dataTransfer.types.includes(TRACKSET_DRAG_MIME)) return;
          ev.preventDefault();
          dropEl.classList.remove("is-dragover");
          const tsId = ev.dataTransfer.getData(TRACKSET_DRAG_MIME);
          if (tsId) await AudioManagerStore.setTrackSetCategory(tsId, targetCatId);
        });
      }

      const tsTagInput = htmlElement.querySelector(".fam-inline-tag-input[data-trackset-id]");
      if (tsTagInput) {
        tsTagInput.focus();
        let keepingOpen = false;
        const tsId = tsTagInput.dataset.tracksetId;
        const commitTag = async (keepOpen, explicitVal = null) => {
          const val = (explicitVal ?? tsTagInput.value).trim();
          if (keepOpen) keepingOpen = true;
          if (val) {
            tsTagInput.value = "";
            await AudioManagerStore.addTrackSetTag(tsId, val);
          }
          if (!keepOpen) {
            this.addingTagTrackSetId = null;
            this.render({ parts: ["tracksets"] });
          } else if (this.rendered) {
            this.element?.querySelector(".fam-inline-tag-input[data-trackset-id]")?.focus();
          }
        };
        const ac = attachTagAutocomplete(tsTagInput, {
          getAllTags: () => AudioManagerStore.getAllTags(),
          getExcludeTags: () => AudioManagerStore.getTrackSet(tsId)?.tags ?? [],
          onCommit: tag => commitTag(true, tag)
        });
        tsTagInput.addEventListener("keydown", async ev => {
          if (ev.key === "Tab" || ev.key === "Enter" || ev.key === ",") {
            ev.preventDefault();
            const picked = (ev.key === "Tab" || ev.key === "Enter") ? ac.getHighlighted() : null;
            const val = picked || tsTagInput.value.trim();
            ac.hide();
            if (val) await commitTag(true, val);
            else {
              this.addingTagTrackSetId = null;
              this.render({ parts: ["tracksets"] });
            }
          } else if (ev.key === "Escape") {
            ev.preventDefault();
            ev.stopPropagation();
            ac.hide();
            this.addingTagTrackSetId = null;
            this.render({ parts: ["tracksets"] });
          }
        });
        tsTagInput.addEventListener("blur", () => {
          if (keepingOpen) return;
          if (this.addingTagTrackSetId !== tsId) return;
          this.addingTagTrackSetId = null;
          setTimeout(() => {
            if (this.rendered && tsTagInput.isConnected && this.addingTagTrackSetId === null) {
              this.render({ parts: ["tracksets"] });
            }
          }, 150);
        });
      }
    }

    if (partId === "soundscapes") {
      bindDebouncedSearch('input[name="soundscapeSearch"]', "searchQuery", "soundscapes");
      for (const el of htmlElement.querySelectorAll('[draggable="true"][data-soundscape-id]')) {
        el.addEventListener("dragstart", ev => {
          const scId = ev.currentTarget.dataset.soundscapeId;
          ev.dataTransfer.setData("text/plain", JSON.stringify({
            type: MACRO_DRAG_TYPE,
            kind: "soundscape",
            id: scId
          }));
        });
      }

      const tagInput = htmlElement.querySelector(".fam-inline-tag-input[data-soundscape-id]");
      if (tagInput) {
        tagInput.focus();
        let keepingOpen = false;
        const scId = tagInput.dataset.soundscapeId;
        const commitTag = async (keepOpen, explicitVal = null) => {
          const val = (explicitVal ?? tagInput.value).trim();
          if (keepOpen) keepingOpen = true;
          if (val) {
            tagInput.value = "";
            await AudioManagerStore.addSoundscapeTag(scId, val);
          }
          if (!keepOpen) {
            this.addingTagSoundscapeId = null;
            this.render({ parts: ["soundscapes"] });
          } else if (this.rendered) {
            this.element?.querySelector(".fam-inline-tag-input[data-soundscape-id]")?.focus();
          }
        };
        const ac = attachTagAutocomplete(tagInput, {
          getAllTags: () => AudioManagerStore.getAllTags(),
          getExcludeTags: () => AudioManagerStore.getSoundscape(scId)?.tags ?? [],
          onCommit: tag => commitTag(true, tag)
        });
        tagInput.addEventListener("keydown", async ev => {
          if (ev.key === "Tab" || ev.key === "Enter" || ev.key === ",") {
            ev.preventDefault();
            const picked = (ev.key === "Tab" || ev.key === "Enter") ? ac.getHighlighted() : null;
            const val = picked || tagInput.value.trim();
            ac.hide();
            if (val) await commitTag(true, val);
            else {
              this.addingTagSoundscapeId = null;
              this.render({ parts: ["soundscapes"] });
            }
          } else if (ev.key === "Escape") {
            ev.preventDefault();
            ev.stopPropagation();
            ac.hide();
            this.addingTagSoundscapeId = null;
            this.render({ parts: ["soundscapes"] });
          }
        });
        tagInput.addEventListener("blur", () => {
          if (keepingOpen) return;
          if (this.addingTagSoundscapeId !== scId) return;
          this.addingTagSoundscapeId = null;
          setTimeout(() => {
            if (this.rendered && tagInput.isConnected && this.addingTagSoundscapeId === null) {
              this.render({ parts: ["soundscapes"] });
            }
          }, 150);
        });
      }
    }

    if (partId === "stingers") {
      bindDebouncedSearch('input[name="stingerSearch"]', "stingerSearchQuery", "stingers");
      bindDebouncedSearch('input[name="stingerLibrarySearch"]', "stingerLibrarySearch", "stingers");
      for (const details of htmlElement.querySelectorAll("details.fam-lib-playlist[data-playlist-id]")) {
        details.addEventListener("toggle", ev => {
          const plId = ev.currentTarget.dataset.playlistId;
          if (!plId) return;
          if (ev.currentTarget.open) this.openLibraryPlaylistIds.add(plId);
          else this.openLibraryPlaylistIds.delete(plId);
        });
      }
      htmlElement.querySelector('input[name="stingerShortOnly"]')?.addEventListener("change", ev => {
        this.stingerShortOnly = ev.currentTarget.checked;
        this.render({ parts: ["stingers"] });
      });
      for (const el of htmlElement.querySelectorAll('[draggable="true"][data-stinger-id]')) {
        el.addEventListener("dragstart", ev => {
          const stingerId = ev.currentTarget.dataset.stingerId;
          ev.dataTransfer.setData("text/plain", JSON.stringify({
            type: MACRO_DRAG_TYPE,
            kind: "stinger",
            id: stingerId
          }));
          ev.dataTransfer.setData(STINGER_DRAG_MIME, stingerId);
          ev.dataTransfer.effectAllowed = "copyMove";
          const tile = ev.currentTarget.closest(".fam-stinger-tile");
          if (tile && ev.dataTransfer.setDragImage) {
            ev.dataTransfer.setDragImage(tile, 24, 24);
          }
        });
      }

      // Drop stinger tiles onto category filter pills to quick-assign category
      for (const pill of htmlElement.querySelectorAll(".fam-pill[data-category-id]")) {
        const targetCatId = pill.dataset.categoryId || "";
        if (!targetCatId) continue;
        pill.addEventListener("dragover", ev => {
          if (!ev.dataTransfer.types.includes(STINGER_DRAG_MIME)) return;
          ev.preventDefault();
          ev.dataTransfer.dropEffect = "move";
          pill.classList.add("is-dragover");
        });
        pill.addEventListener("dragleave", ev => {
          if (!pill.contains(ev.relatedTarget)) pill.classList.remove("is-dragover");
        });
        pill.addEventListener("drop", async ev => {
          const stingerId = ev.dataTransfer.getData(STINGER_DRAG_MIME);
          if (!stingerId) return;
          ev.preventDefault();
          pill.classList.remove("is-dragover");
          await AudioManagerStore.setStingerCategory(stingerId, targetCatId);
        });
      }
    }

    if (partId === "mixer") {
      const tracksScroll = htmlElement.querySelector(".fam-mixer-tracks");
      for (const slider of htmlElement.querySelectorAll(".fam-volume-slider")) {
        slider.addEventListener("wheel", ev => {
          ev.preventDefault();
          ev.stopPropagation();
          if (tracksScroll) tracksScroll.scrollTop += ev.deltaY;
        }, { passive: false });
        slider.addEventListener("input", ev => {
          const { playlistId, soundId, stingerEntryId } = ev.currentTarget.dataset;
          const sliderVal = Number(ev.currentTarget.value);
          const volume = sliderToVolume(sliderVal);
          if (stingerEntryId) {
            AudioEngine.setStingerTrackVolume(stingerEntryId, volume);
            const row = ev.currentTarget.closest(".fam-mixer-sfx-track");
            const muteBtn = row?.querySelector('button[data-action="toggleStingerMute"]');
            const muteIcon = muteBtn?.querySelector("i");
            const isMuted = sliderVal === 0;
            if (muteBtn) muteBtn.classList.toggle("is-muted", isMuted);
            if (muteIcon) muteIcon.className = `fa-solid ${isMuted ? "fa-volume-xmark" : "fa-bolt"}`;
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
      htmlElement.querySelector('input[name="combatRestoreOnEnd"]')?.addEventListener("change", ev => {
        AudioManagerStore.setCombatTrigger({ restoreOnEnd: ev.currentTarget.checked });
      });
    }

    if (partId === "import") {
      htmlElement.querySelector("details.fam-import-subfolders")?.addEventListener("toggle", ev => {
        this.importSubfoldersOpen = ev.currentTarget.open;
      });
      htmlElement.querySelector('select[name="importPlaylistMode"]')?.addEventListener("change", ev => {
        this.importPlaylistMode = ev.currentTarget.value;
        this.#syncImportSelectionForTarget();
        this.render({ parts: ["import"] });
      });
      htmlElement.querySelector('input[name="importCustomPlaylistName"]')?.addEventListener("input", ev => {
        this.importCustomPlaylistName = ev.currentTarget.value;
        this.#syncImportSelectionForTarget();
        this.#syncImportSelectionDOM(htmlElement);
      });
      htmlElement.querySelector('select[name="importBulkChannel"]')?.addEventListener("change", ev => {
        const ch = ev.currentTarget.value;
        this.importBulkChannel = ch;
        for (const f of this.importFiles) {
          if (!f.channelCustom) f.channel = ch;
        }
        this.render({ parts: ["import"] });
      });
      htmlElement.querySelector('select[name="importBoardMode"]')?.addEventListener("change", ev => {
        this.importBoardMode = ev.currentTarget.value;
        this.render({ parts: ["import"] });
      });
      htmlElement.querySelector('select[name="importBoardCategoryId"]')?.addEventListener("change", ev => {
        this.importBoardCategoryId = ev.currentTarget.value;
      });
      htmlElement.querySelector('input[name="importSelectAll"]')?.addEventListener("change", ev => {
        const checked = ev.currentTarget.checked;
        for (const f of this.#getVisibleImportFiles()) {
          const targetPlName = this.#resolveImportTargetPlaylistName(f);
          if (checked && this.#isFileAlreadyInTargetPlaylist(f, targetPlName)) continue;
          f.selected = checked;
          f.userToggled = true;
        }
        this.render({ parts: ["import"] });
      });
      htmlElement.querySelector('input[name="importUploadInput"]')?.addEventListener("change", async ev => {
        const fileList = Array.from(ev.currentTarget.files ?? []);
        ev.currentTarget.value = "";
        if (fileList.length > 0) await this.#uploadLocalFiles(fileList);
      });

      for (const cb of htmlElement.querySelectorAll(".fam-import-row-check")) {
        cb.addEventListener("change", ev => {
          const idx = Number(ev.currentTarget.dataset.index);
          if (this.importFiles[idx]) {
            this.importFiles[idx].selected = ev.currentTarget.checked;
            this.importFiles[idx].userToggled = true;
            this.render({ parts: ["import"] });
          }
        });
      }
      for (const inp of htmlElement.querySelectorAll(".fam-import-name-input")) {
        inp.addEventListener("input", ev => {
          const idx = Number(ev.currentTarget.dataset.index);
          if (this.importFiles[idx]) this.importFiles[idx].name = ev.currentTarget.value;
        });
      }
      for (const sel of htmlElement.querySelectorAll(".fam-import-channel-select")) {
        sel.addEventListener("change", ev => {
          const idx = Number(ev.currentTarget.dataset.index);
          if (this.importFiles[idx]) {
            this.importFiles[idx].channel = ev.currentTarget.value;
            this.importFiles[idx].channelCustom = true;
          }
        });
      }
    }
  }

  /* -------------------------------------------- */
  /*  Action Handlers                             */
  /* -------------------------------------------- */

  static #onSelectCategory(event, target) {
    this.selectedCategory = target.dataset.categoryId || "";
    this.render({ parts: ["soundscapes"] });
  }

  static #onToggleEditMode() {
    this.editMode = !this.editMode;
    if (!this.editMode) {
      this.addingTagTrackSetId = null;
      this.addingTagSoundscapeId = null;
    }
    this.render({ parts: ["tracksets", "soundscapes", "stingers"] });
  }

  static #onToggleTrackSetLibrary() {
    this.trackSetLibraryOpen = !this.trackSetLibraryOpen;
    this.render({ parts: ["tracksets"] });
  }

  static #tracksSignature(tracks) {
    return (tracks ?? []).map(t => `${t.playlistId}:${t.soundId}`).sort().join("|");
  }

  static #findDuplicateTrackSet(tracks, categoryId) {
    const sig = AudioManagerApp.#tracksSignature(tracks);
    if (!sig) return null;
    const targetCat = categoryId || "";
    return AudioManagerStore.getTrackSets().find(ts =>
      (ts.categoryId || "") === targetCat
      && AudioManagerApp.#tracksSignature(ts.tracks) === sig
    ) ?? null;
  }

  static async #promptQuickAddCategory(name, tracks = [], scope = "soundscape") {
    const categories = AudioManagerStore.getCategories(scope);
    if (categories.length === 0) return "";
    if (categories.length === 1) return categories[0].id;

    let picked = null;
    const buttonsHtml = categories.map(cat => {
      const dup = scope === "soundscape" && tracks.length > 0
        ? AudioManagerApp.#findDuplicateTrackSet(tracks, cat.id)
        : null;
      const disabledAttr = dup
        ? `disabled title="${foundry.utils.escapeHTML(game.i18n.format("FAM.Notifications.DuplicateTrackSetInCategory", { name: dup.name, category: cat.name }))}"`
        : "";
      const dupBadge = dup
        ? `<span class="fam-sc-added-check"><i class="fa-solid fa-check"></i></span>`
        : "";
      return `
        <button type="button" class="fam-quick-cat-btn ${dup ? "is-duplicate" : ""}" data-category-id="${cat.id}"
                style="--fam-cat-color: ${foundry.utils.escapeHTML(cat.color || "#3b82f6")};" ${disabledAttr}>
          <i class="${foundry.utils.escapeHTML(cat.icon || "fa-solid fa-music")}"></i>
          <span>${foundry.utils.escapeHTML(cat.name)}</span>
          ${dupBadge}
        </button>
      `;
    }).join("");

    await DialogV2.wait({
      classes: ["fam-window"],
      window: { title: game.i18n.format("FAM.Mixer.PickCategoryTitle", { name }) },
      content: `<div class="fam-dialog-form"><div class="fam-quick-cat-grid">${buttonsHtml}</div></div>`,
      buttons: [{ action: "cancel", label: game.i18n.localize("FAM.Editor.Cancel") }],
      render: (event, dialog) => {
        for (const btn of dialog.element.querySelectorAll(".fam-quick-cat-btn:not(:disabled)")) {
          btn.addEventListener("click", () => {
            picked = btn.dataset.categoryId;
            dialog.close();
          });
        }
      },
      rejectClose: false
    });

    return picked;
  }

  static #onPreviewLibraryTrack(event, target) {
    const { playlistId, soundId } = target.dataset;
    if (playlistId && soundId) {
      AudioEngine.toggleLibraryTrackPreview(playlistId, soundId);
    }
  }

  static async #onQuickAddTrackAsSet(event, target) {
    const { playlistId, soundId } = target.dataset;
    const snd = game.playlists.get(playlistId)?.sounds.get(soundId);
    if (!snd) return;
    const tracks = [{ playlistId, soundId }];
    const categoryId = await AudioManagerApp.#promptQuickAddCategory(snd.name, tracks);
    if (categoryId === null) return;
    const dup = AudioManagerApp.#findDuplicateTrackSet(tracks, categoryId);
    if (dup) {
      const catName = AudioManagerStore.getCategories().find(c => c.id === categoryId)?.name
        ?? game.i18n.localize("FAM.Categories.Uncategorized");
      ui.notifications.warn(game.i18n.format("FAM.Notifications.DuplicateTrackSetInCategory", { name: dup.name, category: catName }));
      return;
    }
    const saved = await AudioManagerStore.saveTrackSet({
      name: snd.name,
      categoryId,
      defaultVolume: snd.volume ?? 0.7,
      tracks
    });
    ui.notifications.info(game.i18n.format("FAM.Notifications.Saved", { name: saved.name }));
  }

  static async #onQuickAddPlaylistAsSet(event, target) {
    event?.preventDefault();
    event?.stopPropagation();
    const playlistId = target.dataset.playlistId;
    const pl = game.playlists.get(playlistId);
    if (!pl || pl.sounds.size === 0) return;

    // Shift+Click: add each track in the playlist as its own individual Track Set
    if (event?.shiftKey) {
      const categoryId = await AudioManagerApp.#promptQuickAddCategory(`${pl.name} (${pl.sounds.size})`);
      if (categoryId === null) return;
      const catName = AudioManagerStore.getCategories().find(c => c.id === categoryId)?.name
        ?? game.i18n.localize("FAM.Categories.Uncategorized");

      let added = 0;
      let skipped = 0;
      for (const snd of pl.sounds.contents) {
        const tracks = [{ playlistId: pl.id, soundId: snd.id }];
        if (AudioManagerApp.#findDuplicateTrackSet(tracks, categoryId)) {
          skipped++;
          continue;
        }
        await AudioManagerStore.saveTrackSet({
          name: snd.name,
          categoryId,
          defaultVolume: snd.volume ?? 0.7,
          tracks
        });
        added++;
      }

      if (added === 0) {
        ui.notifications.warn(game.i18n.format("FAM.Notifications.QuickAddedAllDuplicates", { name: pl.name, category: catName }));
      } else if (skipped > 0) {
        ui.notifications.info(game.i18n.format("FAM.Notifications.QuickAddedBatchSkipped", { added, skipped, category: catName }));
      } else {
        ui.notifications.info(game.i18n.format("FAM.Notifications.QuickAddedBatch", { added, category: catName }));
      }
      return;
    }

    const tracks = pl.sounds.contents.map(s => ({ playlistId: pl.id, soundId: s.id }));
    const categoryId = await AudioManagerApp.#promptQuickAddCategory(pl.name, tracks);
    if (categoryId === null) return;
    const dup = AudioManagerApp.#findDuplicateTrackSet(tracks, categoryId);
    if (dup) {
      const catName = AudioManagerStore.getCategories().find(c => c.id === categoryId)?.name
        ?? game.i18n.localize("FAM.Categories.Uncategorized");
      ui.notifications.warn(game.i18n.format("FAM.Notifications.DuplicateTrackSetInCategory", { name: dup.name, category: catName }));
      return;
    }
    const saved = await AudioManagerStore.saveTrackSet({
      name: pl.name,
      categoryId,
      tracks
    });
    ui.notifications.info(game.i18n.format("FAM.Notifications.Saved", { name: saved.name }));
  }

  static #onStartAddTrackSetTag(event, target) {
    this.addingTagTrackSetId = target.dataset.tracksetId || null;
    this.render({ parts: ["tracksets"] });
  }

  static async #onRemoveTrackSetTag(event, target) {
    const { tracksetId, tag } = target.dataset;
    if (tracksetId && tag) await AudioManagerStore.removeTrackSetTag(tracksetId, tag);
  }

  static #onFilterTrackSetByTag(event, target) {
    const tag = target.dataset.tag;
    if (!tag) return;
    const token = `#${tag}`;
    this.trackSetSearchQuery = this.trackSetSearchQuery.trim().toLowerCase() === token.toLowerCase() ? "" : token;
    this.render({ parts: ["tracksets"] });
  }

  static async #onPlayTrackSet(event, target) {
    await AudioEngine.playTrackSet(target.dataset.tracksetId, { replaceAll: Boolean(event?.shiftKey) });
  }

  static async #onToggleTrackSetLayer(event, target) {
    await AudioEngine.playTrackSet(target.dataset.tracksetId, { keepCategory: true });
  }

  static async #onStopTrackSet(event, target) {
    await AudioEngine.stopTrackSet(target.dataset.tracksetId);
  }

  static #onStartAddTag(event, target) {
    this.addingTagSoundscapeId = target.dataset.soundscapeId || null;
    this.render({ parts: ["soundscapes"] });
  }

  static async #onRemoveCardTag(event, target) {
    const { soundscapeId, tag } = target.dataset;
    if (soundscapeId && tag) {
      await AudioManagerStore.removeSoundscapeTag(soundscapeId, tag);
    }
  }

  static #onFilterSoundscapeByTag(event, target) {
    const tag = target.dataset.tag;
    if (!tag) return;
    const token = `#${tag}`;
    this.searchQuery = this.searchQuery.trim().toLowerCase() === token.toLowerCase() ? "" : token;
    this.render({ parts: ["soundscapes"] });
  }

  static #onClearSoundscapeFilters() {
    this.selectedCategory = "";
    this.searchQuery = "";
    this.render({ parts: ["soundscapes"] });
  }

  static #onClearTrackSetFilters() {
    this.trackSetSearchQuery = "";
    this.render({ parts: ["tracksets"] });
  }

  static #onClearStingerFilters() {
    this.selectedStingerCategory = "";
    this.stingerSearchQuery = "";
    this.render({ parts: ["stingers"] });
  }

  static async #onCreateCategory(event, target, { existing = null, reopenManage = false } = {}) {
    const defaultIcon = existing?.icon || "fa-solid fa-folder";
    const defaultScope = existing?.scope
      || target?.dataset?.scope
      || (this.tabGroups?.primary === "stingers" ? "stinger" : "soundscape");
    const defaultColor = existing?.color || "#6366f1";
    const defaultName = existing?.name || "";
    const iconButtons = ICON_CHOICES.map(ic => `
      <button type="button" class="fam-icon-choice ${ic.value === defaultIcon ? "active" : ""}"
              data-icon="${ic.value}" title="${ic.label}" aria-label="${ic.label}">
        <i class="${ic.value}"></i>
      </button>
    `).join("");

    const content = `
      <div class="fam-dialog-form">
        <div class="form-group">
          <label>${game.i18n.localize("FAM.Categories.Name")}</label>
          <input type="text" name="name" value="${foundry.utils.escapeHTML(defaultName)}" placeholder="e.g. Towns" required autofocus>
        </div>
        <div class="form-group">
          <label>${game.i18n.localize("FAM.Categories.Scope")}</label>
          <select name="scope">
            <option value="soundscape" ${defaultScope === "soundscape" ? "selected" : ""}>${game.i18n.localize("FAM.Categories.ScopeSoundscapes")}</option>
            <option value="stinger" ${defaultScope === "stinger" ? "selected" : ""}>${game.i18n.localize("FAM.Categories.ScopeStingers")}</option>
            <option value="both" ${defaultScope === "both" ? "selected" : ""}>${game.i18n.localize("FAM.Categories.ScopeBoth")}</option>
          </select>
        </div>
        <div class="form-group">
          <label>${game.i18n.localize("FAM.Categories.Color")}</label>
          <input type="color" name="color" value="${foundry.utils.escapeHTML(defaultColor)}">
        </div>
        <div class="fam-dialog-icon-field">
          <label>${game.i18n.localize("FAM.Categories.Icon")}</label>
          <input type="hidden" name="icon" value="${foundry.utils.escapeHTML(defaultIcon)}">
          <div class="fam-icon-picker-grid">${iconButtons}</div>
        </div>
      </div>
    `;

    const result = await DialogV2.prompt({
      classes: ["fam-window"],
      window: { title: game.i18n.localize(existing ? "FAM.Categories.Edit" : "FAM.Categories.Add") },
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
        label: game.i18n.localize(existing ? "FAM.Common.Save" : "FAM.Common.Create"),
        callback: (event, button) => {
          const form = button.form;
          return {
            id: existing?.id,
            sort: existing?.sort,
            name: form.elements.name.value,
            scope: form.elements.scope.value,
            icon: form.elements.icon.value,
            color: form.elements.color.value
          };
        }
      },
      rejectClose: false
    });

    if (result !== null && result !== undefined) {
      if (!result?.name?.trim()) {
        ui.notifications.warn(game.i18n.localize("FAM.Notifications.NameRequiredCategory"));
      } else {
        await AudioManagerStore.saveCategory(result);
      }
    }
    if (reopenManage) AudioManagerApp.#onManageCategories.call(this);
  }

  static async #onManageCategories() {
    const categories = AudioManagerStore.getCategories();
    const scopeLabel = scope => {
      if (scope === "soundscape") return game.i18n.localize("FAM.Categories.ScopeSoundscapes");
      if (scope === "stinger") return game.i18n.localize("FAM.Categories.ScopeStingers");
      return game.i18n.localize("FAM.Categories.ScopeBoth");
    };
    const rows = categories.length
      ? categories.map((cat, idx) => `
          <li class="fam-manage-cat-row" data-category-id="${cat.id}">
            <span class="fam-manage-cat-info">
              <span class="fam-manage-cat-dot" style="background: ${foundry.utils.escapeHTML(cat.color || "#64748b")};">
                <i class="${foundry.utils.escapeHTML(cat.icon || "fa-solid fa-folder")}"></i>
              </span>
              <span>${foundry.utils.escapeHTML(cat.name)}</span>
              <span class="fam-badge fam-badge-pl">${foundry.utils.escapeHTML(scopeLabel(cat.scope))}</span>
            </span>
            <span class="fam-manage-cat-actions">
              <button type="button" class="fam-icon-btn fam-manage-cat-up" data-category-id="${cat.id}"
                      ${idx === 0 ? "disabled" : ""}
                      title="${game.i18n.localize("FAM.Common.MoveUp")}" aria-label="${game.i18n.localize("FAM.Common.MoveUp")}: ${foundry.utils.escapeHTML(cat.name)}">
                <i class="fa-solid fa-chevron-up"></i>
              </button>
              <button type="button" class="fam-icon-btn fam-manage-cat-down" data-category-id="${cat.id}"
                      ${idx === categories.length - 1 ? "disabled" : ""}
                      title="${game.i18n.localize("FAM.Common.MoveDown")}" aria-label="${game.i18n.localize("FAM.Common.MoveDown")}: ${foundry.utils.escapeHTML(cat.name)}">
                <i class="fa-solid fa-chevron-down"></i>
              </button>
              <button type="button" class="fam-icon-btn fam-manage-cat-edit" data-category-id="${cat.id}"
                      title="${game.i18n.localize("FAM.Categories.Edit")}" aria-label="${game.i18n.localize("FAM.Categories.Edit")}: ${foundry.utils.escapeHTML(cat.name)}">
                <i class="fa-solid fa-pen"></i>
              </button>
              <button type="button" class="fam-icon-btn fam-danger fam-manage-cat-delete"
                      data-category-id="${cat.id}"
                      title="${game.i18n.localize("FAM.Categories.DeleteTitle")}"
                      aria-label="${game.i18n.localize("FAM.Categories.DeleteTitle")}: ${foundry.utils.escapeHTML(cat.name)}">
                <i class="fa-solid fa-trash"></i>
              </button>
            </span>
          </li>
        `).join("")
      : `<li class="fam-hint">${game.i18n.localize("FAM.Categories.ManageEmpty")}</li>`;

    const content = `
      <div class="fam-manage-cats">
        <ul class="fam-manage-cat-list">${rows}</ul>
      </div>
    `;

    await DialogV2.wait({
      classes: ["fam-window"],
      window: { title: game.i18n.localize("FAM.Categories.Manage") },
      content,
      buttons: [
        {
          action: "add",
          icon: "fa-solid fa-folder-plus",
          label: game.i18n.localize("FAM.Categories.Add"),
          callback: () => {
            AudioManagerApp.#onCreateCategory.call(this, null, null, { reopenManage: true });
          }
        },
        {
          action: "restore",
          icon: "fa-solid fa-rotate-left",
          label: game.i18n.localize("FAM.Categories.RestoreDefaults"),
          callback: async () => {
            const count = await AudioManagerStore.restoreDefaultCategories();
            if (count > 0) {
              ui.notifications.info(game.i18n.format("FAM.Categories.RestoredCount", { count }));
              AudioManagerApp.#onManageCategories.call(this);
            } else {
              ui.notifications.info(game.i18n.localize("FAM.Categories.AllDefaultsPresent"));
            }
          }
        },
        {
          action: "close",
          label: game.i18n.localize("FAM.Common.Done"),
          default: true
        }
      ],
      render: (event, dialog) => {
        for (const btn of dialog.element.querySelectorAll(".fam-manage-cat-up, .fam-manage-cat-down")) {
          btn.addEventListener("click", async () => {
            const dir = btn.classList.contains("fam-manage-cat-up") ? "up" : "down";
            const moved = await AudioManagerStore.reorderCategory(btn.dataset.categoryId, dir);
            if (!moved) return;
            const row = btn.closest(".fam-manage-cat-row");
            const list = row?.parentElement;
            if (!row || !list) return;
            if (dir === "up" && row.previousElementSibling) {
              list.insertBefore(row, row.previousElementSibling);
            } else if (dir === "down" && row.nextElementSibling) {
              list.insertBefore(row.nextElementSibling, row);
            }
            const allRows = [...list.querySelectorAll(".fam-manage-cat-row")];
            allRows.forEach((r, i) => {
              const upBtn = r.querySelector(".fam-manage-cat-up");
              const downBtn = r.querySelector(".fam-manage-cat-down");
              if (upBtn) upBtn.disabled = i === 0;
              if (downBtn) downBtn.disabled = i === allRows.length - 1;
            });
            btn.focus();
          });
        }
        for (const btn of dialog.element.querySelectorAll(".fam-manage-cat-edit")) {
          btn.addEventListener("click", async () => {
            const cat = AudioManagerStore.getCategories().find(c => c.id === btn.dataset.categoryId);
            if (!cat) return;
            await dialog.close();
            AudioManagerApp.#onCreateCategory.call(this, null, null, { existing: cat, reopenManage: true });
          });
        }
        for (const btn of dialog.element.querySelectorAll(".fam-manage-cat-delete")) {
          btn.addEventListener("click", async () => {
            const id = btn.dataset.categoryId;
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
            const row = btn.closest(".fam-manage-cat-row");
            const list = btn.closest(".fam-manage-cat-list");
            row?.remove();
            if (list) {
              const remaining = [...list.querySelectorAll(".fam-manage-cat-row")];
              if (remaining.length === 0) {
                list.innerHTML = `<li class="fam-hint">${game.i18n.localize("FAM.Categories.ManageEmpty")}</li>`;
              } else {
                remaining.forEach((r, i) => {
                  const upBtn = r.querySelector(".fam-manage-cat-up");
                  const downBtn = r.querySelector(".fam-manage-cat-down");
                  if (upBtn) upBtn.disabled = i === 0;
                  if (downBtn) downBtn.disabled = i === remaining.length - 1;
                });
              }
            }
          });
        }
      },
      rejectClose: false
    });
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

    const triggers = AudioManagerStore.getTriggers();
    const refs = [];
    if ((triggers.combat?.items ?? []).some(i => i.id === id)) {
      refs.push(game.i18n.localize("FAM.Automation.CombatHeader"));
    }
    let sceneRefCount = 0;
    for (const cfg of Object.values(triggers.scenes ?? {})) {
      const inAct = (cfg?.activation ?? []).includes(id);
      const inCombat = (cfg?.combat?.items ?? []).some(i => i.id === id);
      if (inAct || inCombat) sceneRefCount++;
    }
    if (sceneRefCount > 0) {
      refs.push(`${sceneRefCount} ${sceneRefCount === 1 ? "Scene Trigger" : "Scene Triggers"}`);
    }

    const warningHtml = refs.length
      ? `<p class="fam-hint fam-hint-warn">${game.i18n.format("FAM.Soundscapes.DeleteTriggerWarning", { refs: foundry.utils.escapeHTML(refs.join(" and ")) })}</p>`
      : "";

    const confirmed = await DialogV2.confirm({
      window: { title: game.i18n.localize("FAM.Soundscapes.DeleteTitle") },
      content: `<p>${game.i18n.format("FAM.Soundscapes.DeleteConfirm", { name: foundry.utils.escapeHTML(sc.name) })}</p>${warningHtml}`
    });
    if (!confirmed) return;

    const state = AudioManagerStore.getRuntimeState();
    if (state.activeSoundscapeId === id || state.primaryId === id || state.layerIds.includes(id)) {
      await AudioEngine.stopSoundscape(id);
    }
    await AudioManagerStore.deleteSoundscape(id);
    ui.notifications.info(game.i18n.format("FAM.Notifications.Deleted", { name: sc.name }));
  }

  static async #onPlaySoundscape(event, target) {
    await AudioEngine.playSoundscape(target.dataset.soundscapeId, { keepLayers: false });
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

    const refs = [];
    const scCount = AudioManagerStore.getSoundscapes().filter(sc =>
      (sc.items ?? []).some(i => i.type === "trackset" && i.trackSetId === id)
    ).length;
    if (scCount > 0) {
      refs.push(`${scCount} ${scCount === 1 ? "Soundscape" : "Soundscapes"}`);
    }
    const triggers = AudioManagerStore.getTriggers();
    if ((triggers.combat?.items ?? []).some(i => i.id === id)) {
      refs.push(game.i18n.localize("FAM.Automation.CombatHeader"));
    }
    let sceneRefCount = 0;
    for (const cfg of Object.values(triggers.scenes ?? {})) {
      const inAct = (cfg?.activation ?? []).includes(id);
      const inCombat = (cfg?.combat?.items ?? []).some(i => i.id === id);
      if (inAct || inCombat) sceneRefCount++;
    }
    if (sceneRefCount > 0) {
      refs.push(`${sceneRefCount} ${sceneRefCount === 1 ? "Scene Trigger" : "Scene Triggers"}`);
    }

    const warningHtml = refs.length
      ? `<p class="fam-hint fam-hint-warn">${game.i18n.format("FAM.TrackSets.DeleteRefWarning", { refs: foundry.utils.escapeHTML(refs.join(", ")) })}</p>`
      : "";

    const confirmed = await DialogV2.confirm({
      window: { title: game.i18n.localize("FAM.TrackSets.DeleteTitle") },
      content: `<p>${game.i18n.format("FAM.TrackSets.DeleteConfirm", { name: foundry.utils.escapeHTML(ts.name) })}</p>${warningHtml}`
    });
    if (!confirmed) return;

    const state = AudioManagerStore.getRuntimeState();
    if ((state.activeTrackSetIds ?? []).includes(id)) {
      await AudioEngine.stopTrackSet(id);
    }
    await AudioManagerStore.deleteTrackSet(id);
    ui.notifications.info(game.i18n.format("FAM.Notifications.Deleted", { name: ts.name }));
  }

  static #onSelectStingerCategory(event, target) {
    this.selectedStingerCategory = target.dataset.categoryId || "";
    this.render({ parts: ["stingers"] });
  }

  static #onFilterStingerByTag(event, target) {
    const tag = target.dataset.tag;
    if (!tag) return;
    const token = `#${tag}`;
    this.stingerSearchQuery = this.stingerSearchQuery.trim().toLowerCase() === token.toLowerCase() ? "" : token;
    this.render({ parts: ["stingers"] });
  }

  static #onToggleStingerLibrary() {
    this.stingerLibraryOpen = !this.stingerLibraryOpen;
    this.render({ parts: ["stingers"] });
  }

  static #onCreateStinger() {
    new StingerEditorApp(null).render({ force: true });
  }

  static async #onCreateStingerFromTrack(event, target) {
    const { playlistId, soundId } = target.dataset;
    if (!playlistId || !soundId) return;
    if (event?.shiftKey) {
      new StingerEditorApp(null, { playlistId, soundId }).render({ force: true });
      return;
    }
    const snd = game.playlists.get(playlistId)?.sounds.get(soundId);
    if (!snd) return;
    const categoryId = this.selectedStingerCategory
      || await AudioManagerApp.#promptQuickAddCategory(snd.name, [], "stinger");
    if (categoryId === null) return;
    const cat = AudioManagerStore.getCategories("stinger").find(c => c.id === categoryId);
    const saved = await AudioManagerStore.saveStinger({
      name: snd.name,
      categoryId,
      channel: "interface",
      icon: suggestIconForName(snd.name) || cat?.icon || "fa-solid fa-bolt",
      color: cat?.color || "#f59e0b",
      tracks: [{
        playlistId,
        soundId,
        delaySec: 0,
        volume: snd.volume ?? 0.9
      }]
    });
    ui.notifications.info(game.i18n.format("FAM.Notifications.Saved", { name: saved.name }));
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
    const id = target.dataset.stingerId;
    if (!id) return;
    const isActive = AudioEngine.getActiveStingers().some(e => e.stingerId === id);
    if (isActive && !event?.shiftKey) {
      AudioEngine.stopStinger(id);
    } else {
      AudioEngine.playStinger(id);
    }
  }

  static #onStopStinger(event, target) {
    AudioEngine.stopStinger(target.dataset.stingerId);
  }

  static #onAddSceneTrigger() {
    const trackSets = AudioManagerStore.getTrackSets().filter(ts => !ts.presetOnly);
    if (trackSets.length === 0) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.NeedTrackSet"));
      return;
    }
    new SceneTriggerEditorApp(null).render({ force: true });
  }

  static #onEditSceneTrigger(event, target) {
    const sceneId = target.dataset.sceneId;
    if (sceneId) new SceneTriggerEditorApp(sceneId).render({ force: true });
  }

  static #onEditDefaultCombatTrigger() {
    const trackSets = AudioManagerStore.getTrackSets().filter(ts => !ts.presetOnly);
    if (trackSets.length === 0) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.NeedTrackSet"));
      return;
    }
    new SceneTriggerEditorApp(null, { globalCombat: true }).render({ force: true });
  }

  /* -------------------------------------------- */
  /*  Bulk Audio Import Helpers & Actions         */
  /* -------------------------------------------- */

  static #prettifyAudioName(filePath) {
    const rawFile = decodeURIComponent(String(filePath || "").split("/").pop() || "");
    const base = rawFile.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
    if (!base) return "Untitled Track";
    if (base === base.toLowerCase()) {
      return base.replace(/\b\w/g, c => c.toUpperCase());
    }
    return base;
  }

  static #extractFolderLabel(filePath) {
    const parts = String(filePath || "").split("/").filter(Boolean);
    if (parts.length < 2) return "";
    const rawFolder = decodeURIComponent(parts[parts.length - 2]);
    const clean = rawFolder.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
    if (!clean) return "";
    if (clean === clean.toLowerCase()) {
      return clean.replace(/\b\w/g, c => c.toUpperCase());
    }
    return clean;
  }

  #resolveImportTargetPlaylistName(fileEntry) {
    if (this.importPlaylistMode === "default") return "Audio Manager Tracks";
    if (this.importPlaylistMode === "custom") {
      return this.importCustomPlaylistName.trim() || "Audio Manager Tracks";
    }
    if (this.importPlaylistMode.startsWith("pl:")) {
      const plId = this.importPlaylistMode.slice(3);
      return game.playlists.get(plId)?.name ?? "Audio Manager Tracks";
    }
    // "folder" mode
    return fileEntry.folderName || "Audio Manager Tracks";
  }

  #findExistingTargetPlaylist(targetName) {
    if (this.importPlaylistMode.startsWith("pl:")) {
      return game.playlists.get(this.importPlaylistMode.slice(3)) ?? null;
    }
    const lower = targetName.toLowerCase();
    return game.playlists.contents.find(p => p.name.toLowerCase() === lower) ?? null;
  }

  #isFileAlreadyInTargetPlaylist(fileEntry, targetPlName) {
    const pl = this.#findExistingTargetPlaylist(targetPlName);
    if (!pl) return false;
    const norm = p => {
      try { return decodeURIComponent(String(p || "")); }
      catch { return String(p || ""); }
    };
    const targetPath = norm(fileEntry.path);
    return pl.sounds.contents.some(s => norm(s.path) === targetPath);
  }

  #syncImportSelectionForTarget() {
    for (const f of this.importFiles) {
      const targetPlName = this.#resolveImportTargetPlaylistName(f);
      const already = this.#isFileAlreadyInTargetPlaylist(f, targetPlName);
      if (already) {
        f.selected = false;
      } else if (!f.userToggled) {
        f.selected = true;
      }
    }
  }

  #syncImportSelectionDOM(partEl) {
    if (!partEl) return;
    const importedLabel = foundry.utils.escapeHTML(game.i18n.localize("FAM.Import.AlreadyImported"));
    const importedHint = foundry.utils.escapeHTML(game.i18n.localize("FAM.Import.AlreadyImportedHint"));
    const targetPlTitle = foundry.utils.escapeHTML(game.i18n.localize("FAM.Import.TargetPlaylist"));
    for (const cb of partEl.querySelectorAll(".fam-import-row-check")) {
      const idx = Number(cb.dataset.index);
      const entry = this.importFiles[idx];
      if (!entry) continue;
      const targetPlName = this.#resolveImportTargetPlaylistName(entry);
      const already = this.#isFileAlreadyInTargetPlaylist(entry, targetPlName);
      cb.checked = !already && Boolean(entry.selected);
      cb.disabled = already;
      const row = cb.closest(".fam-import-row");
      if (row) {
        row.classList.toggle("is-deselected", already || !entry.selected);
        row.classList.toggle("is-already-imported", already);
        const slot = row.querySelector(".fam-import-status-slot");
        if (slot) {
          if (already) {
            slot.innerHTML = `<span class="fam-badge fam-badge-pl" title="${importedHint}">${importedLabel}</span>`;
          } else if (this.importPlaylistMode === "folder") {
            slot.innerHTML = `<span class="fam-badge fam-badge-ts fam-import-pl-badge" title="${targetPlTitle}"><i class="fa-solid fa-list-music"></i> ${foundry.utils.escapeHTML(targetPlName)}</span>`;
          } else {
            slot.innerHTML = "";
          }
        }
      }
    }
    const visible = this.#getVisibleImportFiles();
    const selectable = visible.filter(f => !this.#isFileAlreadyInTargetPlaylist(f, this.#resolveImportTargetPlaylistName(f)));
    const selectedCount = selectable.filter(f => f.selected).length;
    const selectAll = partEl.querySelector('input[name="importSelectAll"]');
    if (selectAll) {
      selectAll.checked = selectable.length > 0 && selectedCount === selectable.length;
      const summary = selectAll.nextElementSibling;
      if (summary) {
        summary.textContent = game.i18n.format("FAM.Import.SelectedCount", {
          selected: selectedCount,
          total: selectable.length
        });
      }
    }
    const importBtn = partEl.querySelector('button[data-action="runImport"]');
    if (importBtn) {
      importBtn.disabled = this.importBusy || selectedCount === 0;
      importBtn.innerHTML = `<i class="fa-solid fa-file-import"></i> ${foundry.utils.escapeHTML(game.i18n.format("FAM.Import.ImportButton", { count: selectedCount }))}`;
    }
  }

  #getVisibleImportFiles() {
    if (!this.importSubfolderFilter) return this.importFiles;
    const normPath = p => {
      try { return decodeURIComponent(String(p || "")); }
      catch { return String(p || ""); }
    };
    const prefix = normPath(`${String(this.importSubfolderFilter).replace(/\/+$/, "")}/`);
    return this.importFiles.filter(f => normPath(f.path).startsWith(prefix));
  }

  async #scanImportFolder({ scanPath = null, updateSubfolders = true } = {}) {
    const startDir = scanPath || this.importFolderPath;
    if (!startDir) return;
    const FP = foundry.applications.apps.FilePicker.implementation;
    const extensions = Object.keys(CONST.AUDIO_FILE_EXTENSIONS).map(e => (e.startsWith(".") ? e : `.${e}`));

    this.importBusy = true;
    this.importTruncated = false;
    this.importStatusLabel = game.i18n.localize("FAM.Import.StatusScanning");
    this.render({ parts: ["import"] });

    try {
      const discovered = [];
      const queue = [startDir];
      const visited = new Set();
      const MAX_DIRS = 50;
      const MAX_FILES = 500;

      let isRootBrowse = true;
      let directSubfolders = [];
      while (queue.length > 0 && visited.size < MAX_DIRS && discovered.length < MAX_FILES) {
        const dir = queue.shift();
        if (visited.has(dir)) continue;
        visited.add(dir);

        let res;
        try {
          res = await FP.browse(this.importSource, dir, { extensions });
        } catch (err) {
          console.warn(`${MODULE_ID} | Could not browse folder "${dir}":`, err);
          isRootBrowse = false;
          continue;
        }

        if (isRootBrowse) {
          directSubfolders = (res.dirs ?? [])
            .map(subPath => {
              const seg = decodeURIComponent(String(subPath).replace(/\/+$/, "").split("/").pop() || subPath);
              return { path: subPath, name: seg };
            })
            .sort((a, b) => a.name.localeCompare(b.name));
          isRootBrowse = false;
        }

        for (const filePath of res.files ?? []) {
          if (discovered.length >= MAX_FILES) break;
          discovered.push(filePath);
        }

        if (Array.isArray(res.dirs)) {
          for (const sub of res.dirs) {
            if (!visited.has(sub)) queue.push(sub);
          }
        }
      }

      if (updateSubfolders) this.importSubfolders = directSubfolders;
      this.importTruncated = queue.length > 0 || discovered.length >= MAX_FILES;

      const uniquePaths = [...new Set(discovered)].sort((a, b) => a.localeCompare(b));
      this.importFiles = uniquePaths.map(path => {
        const filename = decodeURIComponent(path.split("/").pop() || path);
        const folderName = AudioManagerApp.#extractFolderLabel(path);
        const entry = {
          path,
          filename,
          folderName,
          name: AudioManagerApp.#prettifyAudioName(path),
          channel: this.importBulkChannel,
          selected: true
        };
        const targetPlName = this.#resolveImportTargetPlaylistName(entry);
        if (this.#isFileAlreadyInTargetPlaylist(entry, targetPlName)) {
          entry.selected = false;
        }
        return entry;
      });
    } finally {
      this.importBusy = false;
      this.importStatusLabel = "";
      if (this.rendered) this.render({ parts: ["import"] });
    }
  }

  async #uploadLocalFiles(files) {
    const FP = foundry.applications.apps.FilePicker.implementation;
    let targetDir = this.importSubfolderFilter || this.importFolderPath;
    if (!targetDir) {
      targetDir = "audio";
      try {
        await FP.createDirectory(this.importSource, targetDir);
      } catch {
        // Directory likely already exists
      }
      this.importFolderPath = targetDir;
    }

    this.importBusy = true;
    this.importStatusLabel = game.i18n.localize("FAM.Import.StatusUploading");
    this.render({ parts: ["import"] });

    let uploaded = 0;
    const failed = [];
    try {
      for (const file of files) {
        try {
          const res = await FP.upload(this.importSource, targetDir, file, {}, { notify: false });
          if (res?.path) uploaded++;
          else failed.push(file.name);
        } catch (err) {
          console.warn(`${MODULE_ID} | Failed to upload "${file.name}":`, err);
          failed.push(file.name);
        }
      }
      if (failed.length > 0) {
        ui.notifications.warn(game.i18n.format("FAM.Import.UploadPartialWarning", {
          uploaded,
          failed: failed.length,
          names: failed.slice(0, 3).join(", ") + (failed.length > 3 ? "…" : "")
        }));
      } else if (uploaded > 0) {
        ui.notifications.info(game.i18n.format("FAM.Import.UploadedCount", {
          count: uploaded,
          folder: targetDir
        }));
      }
    } finally {
      this.importBusy = false;
      this.importStatusLabel = "";
    }

    await this.#scanImportFolder();
  }

  static #onBrowseImportFolder() {
    const FP = foundry.applications.apps.FilePicker.implementation;
    const picker = new FP({
      type: "folder",
      current: this.importFolderPath || "",
      callback: async (path, fp) => {
        this.importSource = fp?.activeSource || "data";
        this.importFolderPath = path || "";
        this.importSubfolderFilter = "";
        this.importSubfoldersOpen = false;
        await this.#scanImportFolder();
      }
    });
    picker.render(true);
  }

  static #onFilterImportSubfolder(event, target) {
    const path = target.dataset.folderPath || "";
    this.importSubfolderFilter = this.importSubfolderFilter === path ? "" : path;
    this.render({ parts: ["import"] });
  }

  static async #onRescanImportFolder() {
    await this.#scanImportFolder();
  }

  static #onUploadImportFiles() {
    const input = this.element?.querySelector('input[name="importUploadInput"]');
    input?.click();
  }

  static #onPreviewImportFile(event, target) {
    const idx = Number(target.dataset.index);
    const file = this.importFiles[idx];
    if (file?.path) {
      AudioEngine.toggleFilePreview(file.path, file.channel || "interface");
    }
  }

  static async #onRunImport() {
    const selected = this.#getVisibleImportFiles().filter(f => f.selected);
    if (selected.length === 0) return;

    if (this.importPlaylistMode === "custom" && !this.importCustomPlaylistName.trim()) {
      ui.notifications.warn(game.i18n.localize("FAM.Import.CustomNameRequired"));
      this.element?.querySelector('input[name="importCustomPlaylistName"]')?.focus();
      return;
    }

    this.importBusy = true;
    this.importStatusLabel = game.i18n.localize("FAM.Import.StatusImporting");
    this.render({ parts: ["import"] });

    let importedCount = 0;
    let touchedPlaylists = 0;
    let createdSets = 0;

    try {
      // Group selected files by target playlist name
      const groups = new Map();
      for (const file of selected) {
        const plName = this.#resolveImportTargetPlaylistName(file);
        if (!groups.has(plName)) groups.set(plName, []);
        groups.get(plName).push(file);
      }

      const norm = p => {
        try { return decodeURIComponent(String(p || "")); }
        catch { return String(p || ""); }
      };

      for (const [plName, files] of groups.entries()) {
        let playlist = this.#findExistingTargetPlaylist(plName);
        if (!playlist) {
          playlist = await Playlist.create({
            name: plName,
            channel: files[0]?.channel || this.importBulkChannel || "music"
          });
        }
        if (!playlist) continue;

        const existingPaths = new Set(playlist.sounds.contents.map(s => norm(s.path)));
        const toCreate = [];
        for (const f of files) {
          if (existingPaths.has(norm(f.path))) continue;
          toCreate.push({
            name: (f.name || "").trim() || AudioManagerApp.#prettifyAudioName(f.path),
            path: f.path,
            channel: f.channel || this.importBulkChannel || "music",
            volume: 1.0,
            repeat: false
          });
        }

        if (toCreate.length === 0) continue;
        const createdSounds = await playlist.createEmbeddedDocuments("PlaylistSound", toCreate);
        importedCount += createdSounds.length;
        touchedPlaylists++;

        // Optionally create Mixing Board Track Sets
        if (this.importBoardMode !== "none" && createdSounds.length > 0) {
          const catId = this.importBoardCategoryId || "";
          if (this.importBoardMode === "oneSet") {
            const tracks = createdSounds.map(s => ({ playlistId: playlist.id, soundId: s.id }));
            if (!AudioManagerApp.#findDuplicateTrackSet(tracks, catId)) {
              await AudioManagerStore.saveTrackSet({
                name: playlist.name,
                categoryId: catId,
                defaultVolume: 0.7,
                tracks
              });
              createdSets++;
            }
          } else if (this.importBoardMode === "eachTrack") {
            for (const s of createdSounds) {
              const tracks = [{ playlistId: playlist.id, soundId: s.id }];
              if (AudioManagerApp.#findDuplicateTrackSet(tracks, catId)) continue;
              await AudioManagerStore.saveTrackSet({
                name: s.name,
                categoryId: catId,
                defaultVolume: 0.7,
                tracks
              });
              createdSets++;
            }
          }
        }
      }

      // Uncheck rows that are now imported
      for (const f of this.importFiles) {
        const targetPlName = this.#resolveImportTargetPlaylistName(f);
        if (this.#isFileAlreadyInTargetPlaylist(f, targetPlName)) {
          f.selected = false;
        }
      }

      if (createdSets > 0) {
        ui.notifications.info(game.i18n.format("FAM.Import.ImportedWithSetsSummary", {
          count: importedCount,
          playlists: touchedPlaylists,
          sets: createdSets
        }));
      } else {
        ui.notifications.info(game.i18n.format("FAM.Import.ImportedSummary", {
          count: importedCount,
          playlists: touchedPlaylists
        }));
      }
    } finally {
      this.importBusy = false;
      this.importStatusLabel = "";
      if (this.rendered) this.render({ parts: ["import", "tracksets", "stingers"] });
    }
  }

  static async #onRemoveSceneTrigger(event, target) {
    const sceneId = target.dataset.sceneId;
    if (!sceneId) return;
    const sceneName = game.scenes.get(sceneId)?.name ?? "Scene";
    const confirmed = await DialogV2.confirm({
      window: { title: game.i18n.localize("FAM.Automation.RemoveTriggerTitle") },
      content: `<p>${game.i18n.format("FAM.Automation.RemoveTriggerConfirm", { name: foundry.utils.escapeHTML(sceneName) })}</p>`
    });
    if (!confirmed) return;
    await AudioManagerStore.setSceneTrigger(sceneId, []);
    ui.notifications.info(game.i18n.format("FAM.Notifications.Deleted", { name: sceneName }));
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

  static async #onSaveCurrentMix() {
    const items = AudioEngine.getCurrentMixItems();
    if (items.length === 0) return;

    const state = AudioManagerStore.getRuntimeState();
    const activeSc = state.activeSoundscapeId ? AudioManagerStore.getSoundscape(state.activeSoundscapeId) : null;
    const layerNames = items
      .map(i => AudioManagerStore.getTrackSet(i.trackSetId)?.name)
      .filter(Boolean);

    const defaultName = activeSc ? activeSc.name : layerNames.slice(0, 2).join(" + ");
    const defaultTags = activeSc ? (activeSc.tags ?? []).join(", ") : "";
    const hintText = activeSc
      ? game.i18n.format("FAM.Mixer.SaveMixUpdateHint", { name: foundry.utils.escapeHTML(activeSc.name) })
      : game.i18n.localize("FAM.Mixer.SaveMixHint");

    const content = `
      <div class="fam-dialog-form">
        <p class="fam-hint">${hintText}</p>
        <div class="form-group">
          <label>${game.i18n.localize("FAM.Editor.Name")}</label>
          <input type="text" name="name" placeholder="e.g. Rainy Tavern" value="${foundry.utils.escapeHTML(defaultName)}" required autofocus>
        </div>
        <div class="form-group">
          <label>${game.i18n.localize("FAM.Editor.Tags")}</label>
          <input type="text" name="tags" placeholder="tavern, rain, night" value="${foundry.utils.escapeHTML(defaultTags)}">
        </div>
      </div>
    `;

    const result = await DialogV2.prompt({
      classes: ["fam-window"],
      window: { title: game.i18n.localize("FAM.Mixer.SaveMixTitle"), icon: "fa-solid fa-floppy-disk" },
      content,
      ok: {
        label: game.i18n.localize("FAM.Editor.Save"),
        callback: (event, button) => ({
          name: button.form.elements.name.value,
          tags: button.form.elements.tags.value
        })
      },
      rejectClose: false
    });

    if (result === null || result === undefined) return;
    const name = (result.name || "").trim();
    if (!name) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.NameRequiredSoundscape"));
      return;
    }

    const isUpdatingActive = Boolean(activeSc && name.toLowerCase() === activeSc.name.trim().toLowerCase());
    let targetId = isUpdatingActive ? activeSc.id : null;
    let targetFadeMs = isUpdatingActive ? activeSc.fadeMs : undefined;

    if (!isUpdatingActive) {
      const existingByName = AudioManagerStore.getSoundscapes().find(
        s => s.name.trim().toLowerCase() === name.toLowerCase()
      );
      if (existingByName) {
        const overwrite = await DialogV2.confirm({
          window: { title: game.i18n.localize("FAM.Mixer.SaveMixOverwriteTitle") },
          content: `<p>${game.i18n.format("FAM.Mixer.SaveMixOverwriteConfirm", { name: foundry.utils.escapeHTML(existingByName.name) })}</p>`
        });
        if (!overwrite) return;
        targetId = existingByName.id;
        targetFadeMs = existingByName.fadeMs;
      }
    }

    const saved = await AudioManagerStore.saveSoundscape({
      id: targetId,
      name,
      tags: result.tags,
      fadeMs: targetFadeMs,
      items
    });
    await AudioManagerStore.setRuntimeState({
      ...AudioManagerStore.getRuntimeState(),
      activeSoundscapeId: saved.id
    });
    ui.notifications.info(game.i18n.format("FAM.Notifications.Saved", { name: saved.name }));
  }

  static async #onShowHelp() {
    const content = `
      <ul class="fam-help-list">
        <li>${game.i18n.localize("FAM.Help.TrackSets")}</li>
        <li>${game.i18n.localize("FAM.Help.Soundscapes")}</li>
        <li>${game.i18n.localize("FAM.Help.Stingers")}</li>
        <li>${game.i18n.localize("FAM.Help.Automation")}</li>
        <li>${game.i18n.localize("FAM.Help.Import")}</li>
        <li>${game.i18n.localize("FAM.Help.Macros")}</li>
        <li>${game.i18n.localize("FAM.Help.Shortcuts")}</li>
      </ul>
    `;
    await DialogV2.wait({
      classes: ["fam-window"],
      window: { title: game.i18n.localize("FAM.Help.Title"), icon: "fa-regular fa-circle-question" },
      content,
      buttons: [{ action: "ok", label: game.i18n.localize("FAM.Common.Close"), default: true }],
      rejectClose: false
    });
  }

  static #onToggleMixerCollapse() {
    this.mixerCollapsed = !this.mixerCollapsed;
    if (this.mixerCollapsed) this.mixerExpanded = false;
    this.render({ parts: ["mixer"] });
  }

  static #onToggleMixerExpand() {
    this.mixerExpanded = !this.mixerExpanded;
    if (this.mixerExpanded) this.mixerCollapsed = false;
    this.render({ parts: ["mixer"] });
  }

  static async #onStopAll() {
    await AudioEngine.stopAll();
  }

  static async #onResumeLastMix() {
    await AudioEngine.resumeLastMix();
  }
}
