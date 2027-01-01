import { DEFAULT_FADE_MS, HOOKS, MODULE_ID } from "../constants.mjs";
import { AudioEngine } from "../engine.mjs";
import { AudioManagerStore } from "../store.mjs";
import { attachTagAutocomplete, buildAudioLibrary, sliderToVolume, volumeToPercent, volumeToSlider } from "../utils.mjs";

const { ApplicationV2, DialogV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * Modal editor for creating or editing a reusable Track Set (virtual playlist).
 * Once saved, it can be dropped into any number of Soundscapes.
 */
export class TrackSetEditorApp extends HandlebarsApplicationMixin(ApplicationV2) {
  /**
   * @param {string|null} trackSetId
   * @param {object} [options]
   * @param {(saved: object) => void} [options.onSaved] Optional callback invoked after saving
   */
  constructor(trackSetId = null, options = {}) {
    super({ ...options, id: `fam-trackset-editor-${trackSetId || "new"}` });
    const existing = trackSetId ? AudioManagerStore.getTrackSet(trackSetId) : null;
    this.isEdit = Boolean(existing);
    this.onSaved = options.onSaved ?? null;
    const defaultCatId = AudioManagerStore.getCategories("soundscape")[0]?.id ?? "";
    this.draft = existing
      ? {
          ...foundry.utils.deepClone(existing),
          tags: [...(existing.tags ?? [])]
        }
      : {
          id: null,
          name: "",
          categoryId: defaultCatId,
          tags: [],
          mode: "shuffle",
          defaultVolume: 0.7,
          fadeMs: DEFAULT_FADE_MS,
          tracks: []
        };
    this.librarySearch = "";
    this.openLibraryPlaylistIds = new Set();
    this.#stateHookId = null;
    this.#dirty = false;
  }

  #stateHookId;
  #dirty;

  static DEFAULT_OPTIONS = {
    id: "fam-trackset-editor",
    classes: ["fam-window", "fam-editor-window"],
    position: {
      width: 780,
      height: 560
    },
    window: {
      resizable: true,
      icon: "fa-solid fa-list-ul"
    },
    actions: {
      toggleMode: TrackSetEditorApp.#onToggleMode,
      addPlaylistTracks: TrackSetEditorApp.#onAddPlaylistTracks,
      addSound: TrackSetEditorApp.#onAddSound,
      previewLibraryTrack: TrackSetEditorApp.#onPreviewLibraryTrack,
      moveUp: TrackSetEditorApp.#onMoveUp,
      moveDown: TrackSetEditorApp.#onMoveDown,
      removeTag: TrackSetEditorApp.#onRemoveTag,
      removeTrack: TrackSetEditorApp.#onRemoveTrack,
      togglePreview: TrackSetEditorApp.#onTogglePreview,
      save: TrackSetEditorApp.#onSave,
      cancel: TrackSetEditorApp.#onCancel
    }
  };

  static PARTS = {
    body: {
      template: `modules/${MODULE_ID}/templates/trackset-editor.hbs`,
      scrollable: [
        ".fam-editor-col:nth-child(1) .fam-col-scroll",
        ".fam-editor-col:nth-child(2) .fam-col-scroll"
      ]
    }
  };

  get title() {
    return game.i18n.localize(this.isEdit ? "FAM.TrackSets.TitleEdit" : "FAM.TrackSets.TitleNew");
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

  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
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

  async _onClose(options) {
    AudioEngine.stopLibraryTrackPreview();
    AudioEngine.stopSoundscapePreview({ ownerId: this.id });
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
    const addedSounds = new Set(
      (this.draft.tracks ?? []).map(t => `${t.playlistId}:${t.soundId}`)
    );
    const playlists = buildAudioLibrary(this.librarySearch, {
      includeEmptyPlaylists: true,
      addedSounds,
      previewKey: AudioEngine.libraryPreviewKey
    }).map(pl => ({
      ...pl,
      isOpen: pl.isOpen || this.openLibraryPlaylistIds.has(pl.id)
    }));

    const tracks = (this.draft.tracks ?? []).map((t, index) => {
      const pl = game.playlists.get(t.playlistId);
      const snd = pl?.sounds.get(t.soundId);
      return {
        index,
        isFirst: index === 0,
        isLast: index === this.draft.tracks.length - 1,
        isMissing: !pl || !snd,
        label: snd?.name ?? game.i18n.localize("FAM.Common.MissingTrack"),
        playlistName: pl?.name ?? game.i18n.localize("FAM.Common.Missing")
      };
    });

    return {
      draft: this.draft,
      categories,
      fadeSec: Math.round(((Number(this.draft.fadeMs) || 0) / 1000) * 10) / 10,
      defaultSliderValue: volumeToSlider(this.draft.defaultVolume ?? 0.7),
      defaultVolumePercent: volumeToPercent(this.draft.defaultVolume ?? 0.7),
      isShuffle: this.draft.mode !== "sequential",
      playlists,
      hasLibraryPlaylists: game.playlists.contents.length > 0,
      tracks,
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
    root.querySelector('input[name="fadeSec"]')?.addEventListener("input", ev => {
      const sec = Math.clamp(Number(ev.currentTarget.value) || 0, 0, 15);
      this.draft.fadeMs = Math.round(sec * 1000);
      this.#dirty = true;
    });
    root.querySelector('input[name="defaultVolume"]')?.addEventListener("input", ev => {
      const sliderVal = Number(ev.currentTarget.value);
      this.draft.defaultVolume = sliderToVolume(sliderVal);
      this.#dirty = true;
      AudioEngine.updatePreviewItemVolume("ts_preview", this.draft.defaultVolume);
      const pct = ev.currentTarget.parentElement?.querySelector(".fam-volume-pct");
      if (pct) pct.textContent = `${Math.round(sliderVal * 100)}%`;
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

    for (const details of root.querySelectorAll("details.fam-lib-playlist[data-playlist-id]")) {
      details.addEventListener("toggle", ev => {
        const plId = ev.currentTarget.dataset.playlistId;
        if (!plId) return;
        if (ev.currentTarget.open) this.openLibraryPlaylistIds.add(plId);
        else this.openLibraryPlaylistIds.delete(plId);
      });
    }
  }

  static #onToggleMode() {
    this.draft.mode = this.draft.mode === "sequential" ? "shuffle" : "sequential";
    this.#dirty = true;
    this.render();
  }

  static #onAddPlaylistTracks(event, target) {
    event?.preventDefault();
    event?.stopPropagation();
    const playlistId = target.dataset.playlistId;
    const pl = game.playlists.get(playlistId);
    if (!pl) return;
    let added = false;
    for (const snd of pl.sounds) {
      if (!this.draft.tracks.some(t => t.playlistId === playlistId && t.soundId === snd.id)) {
        this.draft.tracks.push({ playlistId, soundId: snd.id });
        added = true;
      }
    }
    if (added) {
      this.#dirty = true;
      this.render();
    }
  }

  static #onPreviewLibraryTrack(event, target) {
    const { playlistId, soundId } = target.dataset;
    if (playlistId && soundId) AudioEngine.toggleLibraryTrackPreview(playlistId, soundId);
  }

  static #onAddSound(event, target) {
    const { playlistId, soundId } = target.dataset;
    if (!playlistId || !soundId) return;
    if (this.draft.tracks.some(t => t.playlistId === playlistId && t.soundId === soundId)) return;
    this.draft.tracks.push({ playlistId, soundId });
    this.#dirty = true;
    this.render();
  }

  static #onMoveUp(event, target) {
    const idx = Number(target.dataset.index);
    if (idx > 0 && idx < this.draft.tracks.length) {
      const [moved] = this.draft.tracks.splice(idx, 1);
      this.draft.tracks.splice(idx - 1, 0, moved);
      this.#dirty = true;
      this.render();
    }
  }

  static #onMoveDown(event, target) {
    const idx = Number(target.dataset.index);
    if (idx >= 0 && idx < this.draft.tracks.length - 1) {
      const [moved] = this.draft.tracks.splice(idx, 1);
      this.draft.tracks.splice(idx + 1, 0, moved);
      this.#dirty = true;
      this.render();
    }
  }

  static #onRemoveTag(event, target) {
    const tag = target.dataset.tag;
    this.draft.tags = this.draft.tags.filter(t => t !== tag);
    this.#dirty = true;
    this.render({ force: false });
  }

  static #onRemoveTrack(event, target) {
    const idx = Number(target.dataset.index);
    if (Number.isInteger(idx)) {
      this.draft.tracks.splice(idx, 1);
      this.#dirty = true;
      this.render();
    }
  }

  static #onTogglePreview() {
    if (AudioEngine.isPreviewingFor(this.id)) {
      AudioEngine.stopSoundscapePreview({ ownerId: this.id });
    } else {
      if (!this.draft.tracks.length) {
        ui.notifications.warn(game.i18n.localize("FAM.Notifications.PreviewEmptyTrackSet"));
        return;
      }
      AudioEngine.startSoundscapePreview({
        items: [{
          id: "ts_preview",
          type: "trackset",
          mode: this.draft.mode,
          tracks: this.draft.tracks,
          volume: this.draft.defaultVolume ?? 0.7
        }]
      }, { ownerId: this.id });
    }
    this.render();
  }

  static async #onSave() {
    const name = (this.draft.name || "").trim();
    if (!name) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.NameRequiredTrackSet"));
      this.element?.querySelector('input[name="name"]')?.focus();
      return;
    }
    if (!this.draft.tracks.length) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.TracksRequiredTrackSet"));
      return;
    }

    const pendingTag = this.element?.querySelector('input[name="tagEntry"]')?.value?.trim().replace(/^#/, "").toLowerCase();
    if (pendingTag && !this.draft.tags.includes(pendingTag)) {
      this.draft.tags.push(pendingTag);
    }

    const saved = await AudioManagerStore.saveTrackSet({
      id: this.draft.id,
      name,
      categoryId: this.draft.categoryId,
      tags: this.draft.tags,
      mode: this.draft.mode,
      defaultVolume: this.draft.defaultVolume,
      fadeMs: this.draft.fadeMs,
      presetOnly: Boolean(this.draft.presetOnly),
      tracks: this.draft.tracks
    });

    ui.notifications.info(game.i18n.format("FAM.Notifications.Saved", { name: saved.name }));
    if (typeof this.onSaved === "function") this.onSaved(saved);
    this.#dirty = false;
    this.close({ skipDirtyCheck: true });
  }

  static #onCancel() {
    this.close();
  }
}
