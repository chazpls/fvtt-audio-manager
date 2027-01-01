import { DEFAULT_FADE_MS, HOOKS, MODULE_ID } from "../constants.mjs";
import { AudioEngine } from "../engine.mjs";
import { AudioManagerStore } from "../store.mjs";
import { attachTagAutocomplete, buildAudioLibrary, sliderToVolume, volumeToPercent, volumeToSlider } from "../utils.mjs";
import { TrackSetEditorApp } from "./trackset-editor-app.mjs";

const { ApplicationV2, DialogV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * Modal editor for creating or editing a Soundscape by picking reusable Track Sets,
 * whole Foundry Playlists, or individual PlaylistSounds.
 */
export class SoundscapeEditorApp extends HandlebarsApplicationMixin(ApplicationV2) {
  constructor(soundscapeId = null, options = {}) {
    super({ ...options, id: `fam-soundscape-editor-${soundscapeId || "new"}` });
    const existing = soundscapeId ? AudioManagerStore.getSoundscape(soundscapeId) : null;
    this.isEdit = Boolean(existing);
    this.draft = existing
      ? {
          ...existing,
          tags: [...(existing.tags ?? [])]
        }
      : {
          id: null,
          name: "",
          categoryId: "",
          tags: [],
          fadeMs: DEFAULT_FADE_MS,
          items: []
        };
    this.librarySearch = "";
    this.libraryTab = "tracksets";
    this.openLibraryPlaylistIds = new Set();
    this.presetCategoryEdits = new Map();
    this.#dataHookId = null;
    this.#stateHookId = null;
    this.#dirty = false;
    this.#saving = false;
  }

  #dataHookId;
  #stateHookId;
  #dirty;
  #saving;

  static DEFAULT_OPTIONS = {
    id: "fam-soundscape-editor",
    classes: ["fam-window", "fam-editor-window"],
    position: {
      width: 840,
      height: 620
    },
    window: {
      resizable: true,
      icon: "fa-solid fa-sliders"
    },
    actions: {
      setLibraryTab: SoundscapeEditorApp.#onSetLibraryTab,
      createTrackSet: SoundscapeEditorApp.#onCreateTrackSet,
      editTrackSet: SoundscapeEditorApp.#onEditTrackSet,
      addTrackSet: SoundscapeEditorApp.#onAddTrackSet,
      addOneOffPlaylist: SoundscapeEditorApp.#onAddOneOffPlaylist,
      addOneOffTrack: SoundscapeEditorApp.#onAddOneOffTrack,
      previewLibraryTrack: SoundscapeEditorApp.#onPreviewLibraryTrack,
      removeTag: SoundscapeEditorApp.#onRemoveTag,
      removeItem: SoundscapeEditorApp.#onRemoveItem,
      togglePreview: SoundscapeEditorApp.#onTogglePreview,
      save: SoundscapeEditorApp.#onSave,
      cancel: SoundscapeEditorApp.#onCancel
    }
  };

  static PARTS = {
    body: {
      template: `modules/${MODULE_ID}/templates/soundscape-editor.hbs`,
      scrollable: [
        ".fam-editor-col:nth-child(1) .fam-col-scroll",
        ".fam-editor-col:nth-child(2) .fam-col-scroll"
      ]
    }
  };

  get title() {
    return game.i18n.localize(this.isEdit ? "FAM.Editor.TitleEdit" : "FAM.Editor.TitleNew");
  }

  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
    this.#dataHookId = Hooks.on(HOOKS.DATA_CHANGED, () => {
      if (this.rendered && !this.#saving) this.render();
    });
    this.#stateHookId = Hooks.on(HOOKS.STATE_CHANGED, () => {
      if (this.rendered) this.#syncPreviewButtons();
    });
  }

  #syncPreviewButtons() {
    const root = this.element;
    if (!root) return;
    const isPreviewing = AudioEngine.isPreviewingFor(this.id);
    const footerBtn = root.querySelector('button[data-action="togglePreview"]');
    if (footerBtn) {
      footerBtn.classList.toggle("fam-btn-preview-active", isPreviewing);
      footerBtn.classList.toggle("fam-btn-secondary", !isPreviewing);
      footerBtn.innerHTML = `<i class="fa-solid ${isPreviewing ? "fa-stop" : "fa-headphones"}"></i> ${foundry.utils.escapeHTML(game.i18n.localize(isPreviewing ? "FAM.Editor.StopPreview" : "FAM.Editor.Preview"))}`;
    }
    const activeKey = AudioEngine.libraryPreviewKey;
    for (const btn of root.querySelectorAll('button[data-action="previewLibraryTrack"]')) {
      const key = `${btn.dataset.playlistId}:${btn.dataset.soundId}`;
      const active = activeKey === key;
      btn.classList.toggle("is-previewing", active);
      btn.title = game.i18n.localize(active ? "FAM.Editor.StopPreview" : "FAM.Editor.Preview");
      const icon = btn.querySelector("i");
      if (icon) {
        icon.classList.toggle("fa-stop", active);
        icon.classList.toggle("fa-play", !active);
      }
    }
  }

  async close(options = {}) {
    if (this.#dirty && !options.skipDirtyCheck) {
      const confirmed = await DialogV2.confirm({
        window: { title: game.i18n.localize("FAM.Editor.UnsavedTitle") },
        content: `<p>${game.i18n.localize("FAM.Editor.UnsavedConfirm")}</p>`
      });
      if (!confirmed) return this;
    }
    return super.close(options);
  }

  async _onClose(options) {
    AudioEngine.stopLibraryTrackPreview();
    AudioEngine.stopSoundscapePreview({ ownerId: this.id });
    if (this.#dataHookId !== null) {
      Hooks.off(HOOKS.DATA_CHANGED, this.#dataHookId);
      this.#dataHookId = null;
    }
    if (this.#stateHookId !== null) {
      Hooks.off(HOOKS.STATE_CHANGED, this.#stateHookId);
      this.#stateHookId = null;
    }
    return super._onClose(options);
  }

  async _prepareContext() {
    const categories = AudioManagerStore.getCategories("soundscape").map(c => ({
      ...c,
      selected: c.id === this.draft.categoryId
    }));

    const q = this.librarySearch.trim().toLowerCase().replace(/^#/, "");
    const addedTrackSetIds = new Set(
      this.draft.items.filter(i => i.type === "trackset" && i.trackSetId).map(i => i.trackSetId)
    );
    const catMap = new Map(AudioManagerStore.getCategories().map(c => [c.id, c]));

    // Reusable Track Sets library (searchable by name or #tag; excludes one-off presetOnly sets)
    const allTrackSets = AudioManagerStore.getTrackSets().filter(ts => !ts.presetOnly);
    const trackSets = allTrackSets
      .filter(ts => !q || ts.name.toLowerCase().includes(q) || (ts.tags ?? []).some(t => t.includes(q)))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(ts => {
        const cat = catMap.get(ts.categoryId);
        return {
          id: ts.id,
          name: ts.name,
          categoryColor: cat?.color ?? "#64748b",
          categoryIcon: cat?.icon ?? "fa-solid fa-music",
          isShuffle: ts.mode !== "sequential",
          trackCount: ts.tracks?.length ?? 0,
          isAdded: addedTrackSetIds.has(ts.id)
        };
      });

    const addedOneOffSounds = new Set();
    for (const item of this.draft.items) {
      const tracks = item.pendingTrackSet?.tracks
        ?? (item.trackSetId ? AudioManagerStore.getTrackSet(item.trackSetId)?.tracks : null);
      if (tracks?.length === 1) {
        addedOneOffSounds.add(`${tracks[0].playlistId}:${tracks[0].soundId}`);
      }
    }

    const audioPlaylists = this.libraryTab === "audio"
      ? buildAudioLibrary(this.librarySearch, {
          includeEmptyPlaylists: false,
          addedSounds: addedOneOffSounds,
          previewKey: AudioEngine.libraryPreviewKey
        }).map(pl => ({
          ...pl,
          isOpen: pl.isOpen || this.openLibraryPlaylistIds.has(pl.id)
        }))
      : [];

    // Selected Track Set items in this soundscape (including one-off pending/saved presetOnly sets)
    const items = this.draft.items.map(item => {
      const ts = item.pendingTrackSet
        ? item.pendingTrackSet
        : (item.trackSetId ? AudioManagerStore.getTrackSet(item.trackSetId) : item);
      const isPresetOnly = Boolean(item.pendingTrackSet || ts?.presetOnly);
      const currentCatId = item.pendingTrackSet
        ? (item.pendingTrackSet.categoryId || "")
        : (this.presetCategoryEdits.has(item.trackSetId)
            ? this.presetCategoryEdits.get(item.trackSetId)
            : (ts?.categoryId || ""));
      const cat = currentCatId ? catMap.get(currentCatId) : null;
      const count = ts?.tracks?.length ?? 0;
      const isMissing = !ts || count === 0 || (ts.tracks ?? []).some(t => !game.playlists.get(t.playlistId)?.sounds.get(t.soundId));
      const modeLabel = ts?.mode === "sequential"
        ? game.i18n.localize("FAM.Editor.ModeSequential")
        : game.i18n.localize("FAM.Editor.ModeShuffle");
      const vol = item.volume ?? ts?.defaultVolume ?? 0.7;
      return {
        ...item,
        isTrackSet: true,
        isPresetOnly,
        isMissing,
        trackSetId: item.trackSetId ?? null,
        categoryName: cat?.name ?? "",
        categoryColor: cat?.color ?? "#64748b",
        categoryOptions: isPresetOnly
          ? categories.map(c => ({ id: c.id, name: c.name, selected: c.id === currentCatId }))
          : [],
        label: ts?.name ?? game.i18n.localize("FAM.Common.MissingTrackSet"),
        meta: `${count} track(s) · ${modeLabel}`,
        sliderValue: volumeToSlider(vol),
        volumePercent: volumeToPercent(vol)
      };
    });

    return {
      draft: this.draft,
      fadeSec: Math.round(((Number(this.draft.fadeMs) || 0) / 1000) * 10) / 10,
      isAudioTab: this.libraryTab === "audio",
      trackSets,
      hasAnyTrackSets: allTrackSets.length > 0,
      audioPlaylists,
      hasLibraryPlaylists: game.playlists.contents.length > 0,
      items,
      librarySearch: this.librarySearch,
      isPreviewing: AudioEngine.isPreviewingFor(this.id)
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const root = this.element;

    root.querySelector('input[name="name"]')?.addEventListener("input", ev => {
      this.draft.name = ev.currentTarget.value;
      this.#dirty = true;
    });
    root.querySelector('select[name="categoryId"]')?.addEventListener("change", ev => {
      this.draft.categoryId = ev.currentTarget.value;
      this.#dirty = true;
    });
    const tagInput = root.querySelector('input[name="tagEntry"]');
    if (tagInput) {
      const commitTag = (explicitVal = null) => {
        const clean = (explicitVal ?? tagInput.value).trim().replace(/^#/, "").toLowerCase();
        if (!clean) return false;
        if (!this.draft.tags.includes(clean)) {
          this.draft.tags.push(clean);
          this.#dirty = true;
        }
        tagInput.value = "";
        this.render({ force: false }).then(() => {
          this.element?.querySelector('input[name="tagEntry"]')?.focus();
        });
        return true;
      };
      const ac = attachTagAutocomplete(tagInput, {
        getAllTags: () => AudioManagerStore.getAllTags(),
        getExcludeTags: () => this.draft.tags,
        onCommit: tag => commitTag(tag)
      });
      tagInput.addEventListener("keydown", ev => {
        if (ev.key === "Tab" || ev.key === "Enter" || ev.key === ",") {
          const picked = (ev.key === "Tab" || ev.key === "Enter") ? ac.getHighlighted() : null;
          if (picked || tagInput.value.trim()) {
            ev.preventDefault();
            ac.hide();
            commitTag(picked || tagInput.value);
          } else if (ev.key === "Enter" || ev.key === ",") {
            ev.preventDefault();
          }
        } else if (ev.key === "Backspace" && !tagInput.value && this.draft.tags.length > 0) {
          this.draft.tags.pop();
          this.#dirty = true;
          this.render({ force: false }).then(() => {
            this.element?.querySelector('input[name="tagEntry"]')?.focus();
          });
        }
      });
      tagInput.addEventListener("blur", ev => {
        if (!tagInput.value.trim()) return;
        if (ev.relatedTarget?.closest?.(".fam-editor-footer")) return;
        commitTag();
      });
    }
    root.querySelector('input[name="fadeSec"]')?.addEventListener("input", ev => {
      const sec = Math.clamp(Number(ev.currentTarget.value) || 0, 0, 15);
      this.draft.fadeMs = Math.round(sec * 1000);
      this.#dirty = true;
    });

    const libSearch = root.querySelector(".fam-lib-search");
    if (libSearch) {
      const rerenderSearch = foundry.utils.debounce(pos => {
        if (!this.rendered) return;
        this.render({ force: false }).then(() => {
          const input = this.element?.querySelector(".fam-lib-search");
          if (input) {
            input.focus();
            if (pos != null) input.setSelectionRange(pos, pos);
          }
        });
      }, 120);
      libSearch.addEventListener("input", ev => {
        this.librarySearch = ev.currentTarget.value;
        rerenderSearch(ev.currentTarget.selectionStart);
      });
    }

    for (const slider of root.querySelectorAll(".fam-item-volume")) {
      slider.addEventListener("input", ev => {
        const itemId = ev.currentTarget.dataset.itemId;
        const sliderVal = Number(ev.currentTarget.value);
        const volume = sliderToVolume(sliderVal);
        const item = this.draft.items.find(i => i.id === itemId);
        if (item) {
          item.volume = volume;
          this.#dirty = true;
        }
        AudioEngine.updatePreviewItemVolume(itemId, volume);
        const pct = ev.currentTarget.parentElement?.querySelector(".fam-volume-pct");
        if (pct) pct.textContent = `${Math.round(sliderVal * 100)}%`;
      });
    }

    for (const details of root.querySelectorAll("details.fam-lib-playlist[data-playlist-id]")) {
      details.addEventListener("toggle", ev => {
        const plId = ev.currentTarget.dataset.playlistId;
        if (!plId) return;
        if (ev.currentTarget.open) this.openLibraryPlaylistIds.add(plId);
        else this.openLibraryPlaylistIds.delete(plId);
      });
    }

    for (const sel of root.querySelectorAll(".fam-preset-cat-select")) {
      sel.addEventListener("change", ev => {
        const itemId = ev.currentTarget.dataset.itemId;
        const catId = ev.currentTarget.value || "";
        const item = this.draft.items.find(i => i.id === itemId);
        if (!item) return;
        if (item.pendingTrackSet) {
          item.pendingTrackSet.categoryId = catId;
        } else if (item.trackSetId) {
          this.presetCategoryEdits.set(item.trackSetId, catId);
        }
        this.#dirty = true;
      });
    }

    for (const cb of root.querySelectorAll(".fam-item-repeat")) {
      cb.addEventListener("change", ev => {
        const itemId = ev.currentTarget.dataset.itemId;
        const item = this.draft.items.find(i => i.id === itemId);
        if (item) {
          item.repeat = ev.currentTarget.checked;
          this.#dirty = true;
        }
      });
    }
  }

  static #onCreateTrackSet() {
    new TrackSetEditorApp(null, {
      onSaved: saved => {
        if (!this.draft.items.some(i => i.type === "trackset" && i.trackSetId === saved.id)) {
          this.draft.items.push({
            id: `it_${foundry.utils.randomID(8)}`,
            type: "trackset",
            trackSetId: saved.id,
            volume: saved.defaultVolume ?? 0.7
          });
          this.#dirty = true;
          if (AudioEngine.isPreviewingFor(this.id)) {
            AudioEngine.startSoundscapePreview(this.draft, { ownerId: this.id });
          }
        }
        if (this.rendered) this.render();
      }
    }).render({ force: true });
  }

  static #onEditTrackSet(event, target) {
    const trackSetId = target.dataset.tracksetId;
    if (trackSetId) new TrackSetEditorApp(trackSetId).render({ force: true });
  }

  static #onAddTrackSet(event, target) {
    const trackSetId = target.dataset.tracksetId;
    if (!trackSetId) return;
    if (this.draft.items.some(i => i.type === "trackset" && i.trackSetId === trackSetId)) return;
    const ts = AudioManagerStore.getTrackSet(trackSetId);
    this.draft.items.push({
      id: `it_${foundry.utils.randomID(8)}`,
      type: "trackset",
      trackSetId,
      volume: ts?.defaultVolume ?? 0.7
    });
    this.#dirty = true;
    if (AudioEngine.isPreviewingFor(this.id)) AudioEngine.startSoundscapePreview(this.draft, { ownerId: this.id });
    this.render();
  }

  static #onSetLibraryTab(event, target) {
    const tab = target.dataset.libTab;
    if (tab === "tracksets" || tab === "audio") {
      this.libraryTab = tab;
      this.render({ force: false });
    }
  }

  static #onPreviewLibraryTrack(event, target) {
    const { playlistId, soundId } = target.dataset;
    if (playlistId && soundId) {
      AudioEngine.toggleLibraryTrackPreview(playlistId, soundId);
    }
  }

  static #onAddOneOffPlaylist(event, target) {
    event?.preventDefault();
    event?.stopPropagation();
    const playlistId = target.dataset.playlistId;
    const pl = game.playlists.get(playlistId);
    if (!pl || pl.sounds.size === 0) return;
    const tracks = pl.sounds.contents.map(s => ({ playlistId: pl.id, soundId: s.id }));
    const sig = tracks.map(t => `${t.playlistId}:${t.soundId}`).sort().join("|");
    const alreadyExists = this.draft.items.some(i => {
      const existingTracks = i.pendingTrackSet?.tracks
        ?? (i.trackSetId ? AudioManagerStore.getTrackSet(i.trackSetId)?.tracks : null);
      if (!existingTracks || existingTracks.length !== tracks.length) return false;
      return existingTracks.map(t => `${t.playlistId}:${t.soundId}`).sort().join("|") === sig;
    });
    if (alreadyExists) return;
    const defaultCatId = AudioManagerStore.getCategories("soundscape")[0]?.id ?? "";
    this.draft.items.push({
      id: `it_${foundry.utils.randomID(8)}`,
      type: "trackset",
      trackSetId: null,
      volume: 0.7,
      pendingTrackSet: {
        name: pl.name,
        categoryId: defaultCatId,
        mode: "shuffle",
        defaultVolume: 0.7,
        presetOnly: true,
        tracks
      }
    });
    this.#dirty = true;
    if (AudioEngine.isPreviewingFor(this.id)) AudioEngine.startSoundscapePreview(this.draft, { ownerId: this.id });
    this.render();
  }

  static #onAddOneOffTrack(event, target) {
    const { playlistId, soundId } = target.dataset;
    const sound = game.playlists.get(playlistId)?.sounds.get(soundId);
    if (!sound) return;
    const alreadyExists = this.draft.items.some(i => {
      const tracks = i.pendingTrackSet?.tracks ?? (i.trackSetId ? AudioManagerStore.getTrackSet(i.trackSetId)?.tracks : null);
      return tracks?.length === 1 && tracks[0].playlistId === playlistId && tracks[0].soundId === soundId;
    });
    if (alreadyExists) return;
    const defaultCatId = AudioManagerStore.getCategories("soundscape")[0]?.id ?? "";
    const vol = sound.volume ?? 0.7;
    this.draft.items.push({
      id: `it_${foundry.utils.randomID(8)}`,
      type: "trackset",
      trackSetId: null,
      volume: vol,
      pendingTrackSet: {
        name: sound.name,
        categoryId: defaultCatId,
        mode: "shuffle",
        defaultVolume: vol,
        presetOnly: true,
        tracks: [{ playlistId, soundId }]
      }
    });
    this.#dirty = true;
    if (AudioEngine.isPreviewingFor(this.id)) AudioEngine.startSoundscapePreview(this.draft, { ownerId: this.id });
    this.render();
  }

  static #onRemoveTag(event, target) {
    const tag = target.dataset.tag;
    this.draft.tags = this.draft.tags.filter(t => t !== tag);
    this.#dirty = true;
    this.render({ force: false });
  }

  static #onRemoveItem(event, target) {
    const itemId = target.dataset.itemId;
    this.draft.items = this.draft.items.filter(i => i.id !== itemId);
    this.#dirty = true;
    AudioEngine.stopPreviewItem(itemId);
    if (AudioEngine.isPreviewingFor(this.id) && this.draft.items.length === 0) {
      AudioEngine.stopSoundscapePreview({ ownerId: this.id });
    }
    this.render();
  }

  static #onTogglePreview() {
    if (AudioEngine.isPreviewingFor(this.id)) {
      AudioEngine.stopSoundscapePreview({ ownerId: this.id });
    } else {
      if (!this.draft.items.length) {
        ui.notifications.warn(game.i18n.localize("FAM.Notifications.PreviewEmptySoundscape"));
        return;
      }
      AudioEngine.startSoundscapePreview(this.draft, { ownerId: this.id });
    }
    this.render();
  }

  static async #onSave() {
    const name = (this.draft.name || "").trim();
    if (!name) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.NameRequiredSoundscape"));
      this.element?.querySelector('input[name="name"]')?.focus();
      return;
    }
    if (!this.draft.items.length) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.ItemsRequiredSoundscape"));
      return;
    }

    const pendingTag = this.element?.querySelector('input[name="tagEntry"]')?.value?.trim().replace(/^#/, "").toLowerCase();
    if (pendingTag && !this.draft.tags.includes(pendingTag)) {
      this.draft.tags.push(pendingTag);
    }

    this.#saving = true;
    try {
      const resolvedItems = [];
      for (const item of this.draft.items) {
        if (item.pendingTrackSet) {
          const created = await AudioManagerStore.saveTrackSet({
            ...item.pendingTrackSet,
            defaultVolume: item.volume ?? item.pendingTrackSet.defaultVolume ?? 0.7,
            presetOnly: true
          });
          resolvedItems.push({
            id: item.id,
            type: "trackset",
            trackSetId: created.id,
            volume: item.volume ?? created.defaultVolume ?? 0.7
          });
        } else {
          if (item.trackSetId && this.presetCategoryEdits.has(item.trackSetId)) {
            await AudioManagerStore.setTrackSetCategory(item.trackSetId, this.presetCategoryEdits.get(item.trackSetId));
          }
          resolvedItems.push(item);
        }
      }

      const saved = await AudioManagerStore.saveSoundscape({
        id: this.draft.id,
        name,
        categoryId: this.draft.categoryId,
        tags: this.draft.tags,
        fadeMs: Math.clamp(Number(this.draft.fadeMs) || 0, 0, 15000),
        items: resolvedItems
      });

      ui.notifications.info(game.i18n.format("FAM.Notifications.Saved", { name: saved.name }));
      this.#dirty = false;
      this.close({ skipDirtyCheck: true });
    } finally {
      this.#saving = false;
    }
  }

  static #onCancel() {
    this.close();
  }
}
