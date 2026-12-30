import { DEFAULT_FADE_MS, HOOKS, MODULE_ID } from "../constants.mjs";
import { AudioEngine } from "../engine.mjs";
import { AudioManagerStore } from "../store.mjs";
import { buildAudioLibrary, sliderToVolume, volumeToPercent, volumeToSlider } from "../utils.mjs";
import { TrackSetEditorApp } from "./trackset-editor-app.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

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
          tagsText: (existing.tags ?? []).join(", ")
        }
      : {
          id: null,
          name: "",
          categoryId: "",
          tags: [],
          tagsText: "",
          fadeMs: DEFAULT_FADE_MS,
          items: []
        };
    this.librarySearch = "";
    this.#dataHookId = null;
  }

  #dataHookId;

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
      createTrackSet: SoundscapeEditorApp.#onCreateTrackSet,
      editTrackSet: SoundscapeEditorApp.#onEditTrackSet,
      addTrackSet: SoundscapeEditorApp.#onAddTrackSet,
      addPlaylist: SoundscapeEditorApp.#onAddPlaylist,
      addSound: SoundscapeEditorApp.#onAddSound,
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
      if (this.rendered) this.render();
    });
  }

  async _onClose(options) {
    AudioEngine.stopSoundscapePreview();
    if (this.#dataHookId !== null) {
      Hooks.off(HOOKS.DATA_CHANGED, this.#dataHookId);
      this.#dataHookId = null;
    }
    return super._onClose(options);
  }

  async _prepareContext() {
    const categories = AudioManagerStore.getCategories().map(c => ({
      ...c,
      selected: c.id === this.draft.categoryId
    }));

    const q = this.librarySearch.trim().toLowerCase();

    // Reusable Track Sets library
    const trackSets = AudioManagerStore.getTrackSets()
      .filter(ts => !q || ts.name.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(ts => ({
        id: ts.id,
        name: ts.name,
        isShuffle: ts.mode !== "sequential",
        trackCount: ts.tracks?.length ?? 0
      }));

    // Foundry Playlists library
    const playlists = buildAudioLibrary(this.librarySearch, { includeEmptyPlaylists: true });

    // Selected items in this soundscape
    const items = this.draft.items.map(item => {
      if (item.type === "trackset") {
        const ts = item.trackSetId ? AudioManagerStore.getTrackSet(item.trackSetId) : item;
        const count = ts?.tracks?.length ?? 0;
        const modeLabel = ts?.mode === "sequential"
          ? game.i18n.localize("FAM.Editor.ModeSequential")
          : game.i18n.localize("FAM.Editor.ModeShuffle");
        const vol = item.volume ?? 0.7;
        return {
          ...item,
          isTrackSet: true,
          isPlaylist: false,
          isSound: false,
          trackSetId: item.trackSetId ?? null,
          label: ts?.name ?? game.i18n.localize("FAM.Common.MissingTrackSet"),
          meta: `${count} track(s) · ${modeLabel}`,
          sliderValue: volumeToSlider(vol),
          volumePercent: volumeToPercent(vol)
        };
      }

      const pl = game.playlists.get(item.playlistId);
      const snd = item.type === "sound" ? pl?.sounds.get(item.soundId) : null;
      const label = item.type === "playlist"
        ? (pl?.name ?? game.i18n.localize("FAM.Common.MissingPlaylist"))
        : `${pl?.name ?? game.i18n.localize("FAM.Common.Missing")} — ${snd?.name ?? game.i18n.localize("FAM.Common.MissingTrack")}`;
      const vol = item.volume ?? 0.8;
      return {
        ...item,
        isTrackSet: false,
        isPlaylist: item.type === "playlist",
        isSound: item.type === "sound",
        label,
        sliderValue: volumeToSlider(vol),
        volumePercent: volumeToPercent(vol)
      };
    });

    return {
      draft: this.draft,
      categories,
      trackSets,
      playlists,
      items,
      librarySearch: this.librarySearch,
      isPreviewing: AudioEngine.isPreviewingSoundscape
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const root = this.element;

    root.querySelector('input[name="name"]')?.addEventListener("input", ev => {
      this.draft.name = ev.currentTarget.value;
    });
    root.querySelector('select[name="categoryId"]')?.addEventListener("change", ev => {
      this.draft.categoryId = ev.currentTarget.value;
    });
    root.querySelector('input[name="tags"]')?.addEventListener("input", ev => {
      this.draft.tagsText = ev.currentTarget.value;
    });
    root.querySelector('input[name="fadeMs"]')?.addEventListener("input", ev => {
      this.draft.fadeMs = Number(ev.currentTarget.value) || 0;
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
        if (item) item.volume = volume;
        AudioEngine.updatePreviewItemVolume(itemId, volume);
        const pct = ev.currentTarget.parentElement?.querySelector(".fam-volume-pct");
        if (pct) pct.textContent = `${Math.round(sliderVal * 100)}%`;
      });
    }

    for (const cb of root.querySelectorAll(".fam-item-repeat")) {
      cb.addEventListener("change", ev => {
        const itemId = ev.currentTarget.dataset.itemId;
        const item = this.draft.items.find(i => i.id === itemId);
        if (item) item.repeat = ev.currentTarget.checked;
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
            volume: 0.7
          });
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
    this.draft.items.push({
      id: `it_${foundry.utils.randomID(8)}`,
      type: "trackset",
      trackSetId,
      volume: 0.7
    });
    if (AudioEngine.isPreviewingSoundscape) AudioEngine.startSoundscapePreview(this.draft);
    this.render();
  }

  static #onAddPlaylist(event, target) {
    const playlistId = target.dataset.playlistId;
    if (!playlistId) return;
    if (this.draft.items.some(i => i.type === "playlist" && i.playlistId === playlistId)) return;
    this.draft.items.push({
      id: `it_${foundry.utils.randomID(8)}`,
      type: "playlist",
      playlistId,
      soundId: null,
      volume: 0.7,
      repeat: null
    });
    if (AudioEngine.isPreviewingSoundscape) AudioEngine.startSoundscapePreview(this.draft);
    this.render();
  }

  static #onAddSound(event, target) {
    const { playlistId, soundId } = target.dataset;
    if (!playlistId || !soundId) return;
    if (this.draft.items.some(i => i.type === "sound" && i.playlistId === playlistId && i.soundId === soundId)) return;
    const sound = game.playlists.get(playlistId)?.sounds.get(soundId);
    this.draft.items.push({
      id: `it_${foundry.utils.randomID(8)}`,
      type: "sound",
      playlistId,
      soundId,
      volume: sound?.volume ?? 0.7,
      repeat: sound?.repeat ?? true
    });
    if (AudioEngine.isPreviewingSoundscape) AudioEngine.startSoundscapePreview(this.draft);
    this.render();
  }

  static #onRemoveItem(event, target) {
    const itemId = target.dataset.itemId;
    this.draft.items = this.draft.items.filter(i => i.id !== itemId);
    AudioEngine.stopPreviewItem(itemId);
    if (AudioEngine.isPreviewingSoundscape && this.draft.items.length === 0) {
      AudioEngine.stopSoundscapePreview();
    }
    this.render();
  }

  static #onTogglePreview() {
    if (AudioEngine.isPreviewingSoundscape) {
      AudioEngine.stopSoundscapePreview();
    } else {
      if (!this.draft.items.length) {
        ui.notifications.warn(game.i18n.localize("FAM.Notifications.PreviewEmptySoundscape"));
        return;
      }
      AudioEngine.startSoundscapePreview(this.draft);
    }
    this.render();
  }

  static async #onSave() {
    const name = (this.draft.name || "").trim();
    if (!name) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.NameRequiredSoundscape"));
      return;
    }

    const saved = await AudioManagerStore.saveSoundscape({
      id: this.draft.id,
      name,
      categoryId: this.draft.categoryId,
      tags: this.draft.tagsText,
      fadeMs: this.draft.fadeMs,
      items: this.draft.items
    });

    ui.notifications.info(game.i18n.format("FAM.Notifications.Saved", { name: saved.name }));
    this.close();
  }

  static #onCancel() {
    this.close();
  }
}
