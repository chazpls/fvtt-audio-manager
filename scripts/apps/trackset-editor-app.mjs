import { MODULE_ID } from "../constants.mjs";
import { AudioManagerStore } from "../store.mjs";
import { buildAudioLibrary } from "../utils.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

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
    this.draft = existing
      ? foundry.utils.deepClone(existing)
      : {
          id: null,
          name: "",
          mode: "shuffle",
          tracks: []
        };
    this.librarySearch = "";
  }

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
      moveUp: TrackSetEditorApp.#onMoveUp,
      moveDown: TrackSetEditorApp.#onMoveDown,
      removeTrack: TrackSetEditorApp.#onRemoveTrack,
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

  async _prepareContext() {
    const playlists = buildAudioLibrary(this.librarySearch, { includeEmptyPlaylists: true });

    const tracks = (this.draft.tracks ?? []).map((t, index) => {
      const pl = game.playlists.get(t.playlistId);
      const snd = pl?.sounds.get(t.soundId);
      return {
        index,
        isFirst: index === 0,
        isLast: index === this.draft.tracks.length - 1,
        label: snd?.name ?? game.i18n.localize("FAM.Common.MissingTrack"),
        playlistName: pl?.name ?? game.i18n.localize("FAM.Common.Missing")
      };
    });

    return {
      draft: this.draft,
      isShuffle: this.draft.mode !== "sequential",
      playlists,
      tracks,
      librarySearch: this.librarySearch
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const root = this.element;

    root.querySelector('input[name="name"]')?.addEventListener("input", ev => {
      this.draft.name = ev.currentTarget.value;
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
  }

  static #onToggleMode() {
    this.draft.mode = this.draft.mode === "sequential" ? "shuffle" : "sequential";
    this.render();
  }

  static #onAddPlaylistTracks(event, target) {
    const playlistId = target.dataset.playlistId;
    const pl = game.playlists.get(playlistId);
    if (!pl) return;
    for (const snd of pl.sounds) {
      if (!this.draft.tracks.some(t => t.playlistId === playlistId && t.soundId === snd.id)) {
        this.draft.tracks.push({ playlistId, soundId: snd.id });
      }
    }
    this.render();
  }

  static #onAddSound(event, target) {
    const { playlistId, soundId } = target.dataset;
    if (!playlistId || !soundId) return;
    if (this.draft.tracks.some(t => t.playlistId === playlistId && t.soundId === soundId)) return;
    this.draft.tracks.push({ playlistId, soundId });
    this.render();
  }

  static #onMoveUp(event, target) {
    const idx = Number(target.dataset.index);
    if (idx > 0 && idx < this.draft.tracks.length) {
      const [moved] = this.draft.tracks.splice(idx, 1);
      this.draft.tracks.splice(idx - 1, 0, moved);
      this.render();
    }
  }

  static #onMoveDown(event, target) {
    const idx = Number(target.dataset.index);
    if (idx >= 0 && idx < this.draft.tracks.length - 1) {
      const [moved] = this.draft.tracks.splice(idx, 1);
      this.draft.tracks.splice(idx + 1, 0, moved);
      this.render();
    }
  }

  static #onRemoveTrack(event, target) {
    const idx = Number(target.dataset.index);
    if (Number.isInteger(idx)) {
      this.draft.tracks.splice(idx, 1);
      this.render();
    }
  }

  static async #onSave() {
    const name = (this.draft.name || "").trim();
    if (!name) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.NameRequiredTrackSet"));
      return;
    }

    const saved = await AudioManagerStore.saveTrackSet({
      id: this.draft.id,
      name,
      mode: this.draft.mode,
      tracks: this.draft.tracks
    });

    ui.notifications.info(game.i18n.format("FAM.Notifications.Saved", { name: saved.name }));
    if (typeof this.onSaved === "function") this.onSaved(saved);
    this.close();
  }

  static #onCancel() {
    this.close();
  }
}
