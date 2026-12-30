import { ICON_CHOICES, MODULE_ID } from "../constants.mjs";
import { AudioEngine } from "../engine.mjs";
import { AudioManagerStore } from "../store.mjs";
import { buildAudioLibrary, sliderToVolume, volumeToPercent, volumeToSlider } from "../utils.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * Modal editor for creating or editing a one-shot SFX / Stinger (single or multi-track combo
 * with per-track start delay in seconds and volume).
 */
export class StingerEditorApp extends HandlebarsApplicationMixin(ApplicationV2) {
  /**
   * @param {string|null} stingerId
   * @param {object} [prefill]  Optional prefilled `{ playlistId, soundId }` when creating from the audio library
   * @param {object} [options]
   */
  constructor(stingerId = null, prefill = null, options = {}) {
    super({ ...options, id: `fam-stinger-editor-${stingerId || "new"}` });
    const existing = stingerId ? AudioManagerStore.getStinger(stingerId) : null;
    this.isEdit = Boolean(existing);

    const prefillSound = (!existing && prefill?.playlistId && prefill?.soundId)
      ? game.playlists.get(prefill.playlistId)?.sounds.get(prefill.soundId)
      : null;

    this.draft = existing
      ? {
          ...existing,
          tagsText: (existing.tags ?? []).join(", "),
          tracks: foundry.utils.deepClone(existing.tracks ?? [])
        }
      : {
          id: null,
          name: prefillSound?.name ?? "",
          categoryId: "",
          tags: [],
          tagsText: "",
          channel: "interface",
          icon: "fa-solid fa-bolt",
          color: "#f59e0b",
          tracks: prefill?.playlistId && prefill?.soundId
            ? [{
                id: `str_${foundry.utils.randomID(8)}`,
                playlistId: prefill.playlistId,
                soundId: prefill.soundId,
                delaySec: 0,
                volume: prefillSound?.volume ?? 0.9
              }]
            : []
        };

    this.librarySearch = "";
    this.iconPickerOpen = false;
  }

  static DEFAULT_OPTIONS = {
    id: "fam-stinger-editor",
    classes: ["fam-window", "fam-editor-window", "fam-stinger-editor-window"],
    position: {
      width: 820,
      height: 600
    },
    window: {
      resizable: true,
      icon: "fa-solid fa-bolt"
    },
    actions: {
      toggleIconPicker: StingerEditorApp.#onToggleIconPicker,
      pickIcon: StingerEditorApp.#onPickIcon,
      addTrack: StingerEditorApp.#onAddTrack,
      removeTrack: StingerEditorApp.#onRemoveTrack,
      preview: StingerEditorApp.#onPreview,
      save: StingerEditorApp.#onSave,
      cancel: StingerEditorApp.#onCancel
    }
  };

  static PARTS = {
    body: {
      template: `modules/${MODULE_ID}/templates/stinger-editor.hbs`,
      scrollable: [
        ".fam-editor-col:nth-child(1) .fam-col-scroll",
        ".fam-editor-col:nth-child(2) .fam-col-scroll"
      ]
    }
  };

  get title() {
    return game.i18n.localize(this.isEdit ? "FAM.Stingers.Edit" : "FAM.Stingers.Add");
  }

  async _prepareContext() {
    const categories = AudioManagerStore.getCategories().map(c => ({
      ...c,
      selected: c.id === this.draft.categoryId
    }));

    const playlists = buildAudioLibrary(this.librarySearch);

    const tracks = (this.draft.tracks ?? []).map(t => {
      const pl = game.playlists.get(t.playlistId);
      const snd = pl?.sounds.get(t.soundId);
      const vol = t.volume ?? 0.9;
      return {
        ...t,
        label: snd?.name ?? game.i18n.localize("FAM.Common.MissingTrack"),
        playlistName: pl?.name ?? game.i18n.localize("FAM.Common.Missing"),
        delaySec: Number(t.delaySec ?? 0),
        sliderValue: volumeToSlider(vol),
        volumePercent: volumeToPercent(vol)
      };
    });

    const iconChoices = ICON_CHOICES.map(ic => ({
      ...ic,
      selected: ic.value === this.draft.icon
    }));
    const selectedIcon = ICON_CHOICES.find(ic => ic.value === this.draft.icon);

    return {
      draft: this.draft,
      categories,
      playlists,
      tracks,
      librarySearch: this.librarySearch,
      iconChoices,
      iconPickerOpen: this.iconPickerOpen,
      selectedIconLabel: selectedIcon?.label ?? game.i18n.localize("FAM.Common.CustomIcon"),
      isInterface: this.draft.channel === "interface",
      isEnvironment: this.draft.channel === "environment",
      isMusic: this.draft.channel === "music"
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
    root.querySelector('select[name="channel"]')?.addEventListener("change", ev => {
      this.draft.channel = ev.currentTarget.value;
    });
    root.querySelector('input[name="tags"]')?.addEventListener("input", ev => {
      this.draft.tagsText = ev.currentTarget.value;
    });
    root.querySelector('input[name="color"]')?.addEventListener("input", ev => {
      this.draft.color = ev.currentTarget.value;
      const preview = root.querySelector(".fam-icon-picker-trigger > i:first-child");
      if (preview) preview.style.color = this.draft.color;
    });

    // Library search
    const libSearch = root.querySelector(".fam-lib-search");
    if (libSearch) {
      const rerenderSearch = foundry.utils.debounce(pos => {
        if (!this.rendered) return;
        this.render({ force: false }).then(() => {
          const el = this.element?.querySelector(".fam-lib-search");
          if (el) {
            el.focus();
            if (pos != null) el.setSelectionRange(pos, pos);
          }
        });
      }, 120);
      libSearch.addEventListener("input", ev => {
        this.librarySearch = ev.currentTarget.value;
        rerenderSearch(ev.currentTarget.selectionStart);
      });
    }

    // Per-track delay (seconds)
    for (const input of root.querySelectorAll(".fam-stinger-delay")) {
      input.addEventListener("input", ev => {
        const trackId = ev.currentTarget.dataset.trackId;
        const val = Math.max(0, Number(ev.currentTarget.value) || 0);
        const track = this.draft.tracks.find(t => t.id === trackId);
        if (track) track.delaySec = val;
      });
    }

    // Per-track volume slider
    for (const slider of root.querySelectorAll(".fam-stinger-vol")) {
      slider.addEventListener("input", ev => {
        const trackId = ev.currentTarget.dataset.trackId;
        const sliderVal = Number(ev.currentTarget.value);
        const volume = sliderToVolume(sliderVal);
        const track = this.draft.tracks.find(t => t.id === trackId);
        if (track) track.volume = volume;
        const pct = ev.currentTarget.parentElement?.querySelector(".fam-volume-pct");
        if (pct) pct.textContent = `${Math.round(sliderVal * 100)}%`;
      });
    }
  }

  static #onToggleIconPicker() {
    this.iconPickerOpen = !this.iconPickerOpen;
    this.render();
  }

  static #onPickIcon(event, target) {
    this.draft.icon = target.dataset.icon || "fa-solid fa-bolt";
    this.iconPickerOpen = false;
    this.render();
  }

  static #onAddTrack(event, target) {
    const { playlistId, soundId } = target.dataset;
    if (!playlistId || !soundId) return;
    const sound = game.playlists.get(playlistId)?.sounds.get(soundId);

    // Auto-fill stinger name if still empty
    if (!this.draft.name && sound?.name) {
      this.draft.name = sound.name;
    }

    this.draft.tracks.push({
      id: `str_${foundry.utils.randomID(8)}`,
      playlistId,
      soundId,
      delaySec: 0,
      volume: sound?.volume ?? 0.9
    });
    this.render();
  }

  static #onRemoveTrack(event, target) {
    const trackId = target.dataset.trackId;
    this.draft.tracks = this.draft.tracks.filter(t => t.id !== trackId);
    this.render();
  }

  static #onPreview() {
    if (!this.draft.tracks.length) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.PreviewEmptyStinger"));
      return;
    }
    AudioEngine.playStingerData(this.draft, { broadcast: false });
  }

  static async #onSave() {
    const name = (this.draft.name || "").trim();
    if (!name) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.NameRequiredStinger"));
      return;
    }
    if (!this.draft.tracks.length) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.TracksRequiredStinger"));
      return;
    }

    const saved = await AudioManagerStore.saveStinger({
      id: this.draft.id,
      name,
      categoryId: this.draft.categoryId,
      tags: this.draft.tagsText,
      channel: this.draft.channel,
      icon: this.draft.icon,
      color: this.draft.color,
      tracks: this.draft.tracks
    });

    ui.notifications.info(game.i18n.format("FAM.Notifications.Saved", { name: saved.name }));
    this.close();
  }

  static #onCancel() {
    this.close();
  }
}
