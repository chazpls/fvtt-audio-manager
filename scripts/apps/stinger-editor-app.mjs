import { HOOKS, ICON_CHOICES, MODULE_ID } from "../constants.mjs";
import { AudioEngine } from "../engine.mjs";
import { AudioManagerStore } from "../store.mjs";
import { attachTagAutocomplete, buildAudioLibrary, probeMissingTrackDurations, sliderToVolume, suggestIconForName, volumeToPercent, volumeToSlider } from "../utils.mjs";

const { ApplicationV2, DialogV2, HandlebarsApplicationMixin } = foundry.applications.api;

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
          tags: [...(existing.tags ?? [])],
          tracks: foundry.utils.deepClone(existing.tracks ?? [])
        }
      : {
          id: null,
          name: prefillSound?.name ?? "",
          categoryId: "",
          tags: [],
          channel: "interface",
          icon: suggestIconForName(prefillSound?.name) || "fa-solid fa-bolt",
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
    this.openLibraryPlaylistIds = new Set();
    this.shortOnly = true;
    this.iconPickerOpen = false;
    this.#stateHookId = null;
    this.#outsideClickHandler = null;
    this.#escapeHandler = null;
    this.#iconManuallyPicked = Boolean(existing);
    this.#dirty = Boolean(!existing && prefill?.playlistId && prefill?.soundId);
  }

  #stateHookId;
  #outsideClickHandler;
  #escapeHandler;
  #iconManuallyPicked;
  #dirty;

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
      previewLibraryTrack: StingerEditorApp.#onPreviewLibraryTrack,
      removeTag: StingerEditorApp.#onRemoveTag,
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
    const isPreviewing = AudioEngine.isPreviewingStinger;
    const footerBtn = root.querySelector('button[data-action="preview"]');
    if (footerBtn) {
      footerBtn.classList.toggle("fam-btn-preview-active", isPreviewing);
      footerBtn.classList.toggle("fam-btn-secondary", !isPreviewing);
      footerBtn.innerHTML = `<i class="fa-solid ${isPreviewing ? "fa-stop" : "fa-headphones"}"></i> ${foundry.utils.escapeHTML(game.i18n.localize(isPreviewing ? "FAM.Editor.StopPreview" : "FAM.Stingers.Preview"))}`;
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

  #unbindPickerDismiss() {
    if (this.#outsideClickHandler) {
      document.removeEventListener("pointerdown", this.#outsideClickHandler, true);
      this.#outsideClickHandler = null;
    }
    if (this.#escapeHandler) {
      document.removeEventListener("keydown", this.#escapeHandler, true);
      this.#escapeHandler = null;
    }
  }

  async _onClose(options) {
    this.#unbindPickerDismiss();
    AudioEngine.stopLibraryTrackPreview();
    AudioEngine.stopPreviewStingers();
    if (this.#stateHookId !== null) {
      Hooks.off(HOOKS.STATE_CHANGED, this.#stateHookId);
      this.#stateHookId = null;
    }
    return super._onClose(options);
  }

  async _prepareContext() {
    const categories = AudioManagerStore.getCategories("stinger").map(c => ({
      ...c,
      selected: c.id === this.draft.categoryId
    }));

    if (this.shortOnly) {
      probeMissingTrackDurations(() => {
        if (this.rendered && this.shortOnly) this.render();
      });
    }

    const playlists = buildAudioLibrary(this.librarySearch, {
      maxDurationSec: this.shortOnly ? 60 : null,
      previewKey: AudioEngine.libraryPreviewKey
    }).map(pl => ({
      ...pl,
      isOpen: pl.isOpen || this.openLibraryPlaylistIds.has(pl.id)
    }));

    const tracks = (this.draft.tracks ?? []).map(t => {
      const pl = game.playlists.get(t.playlistId);
      const snd = pl?.sounds.get(t.soundId);
      const vol = t.volume ?? 0.9;
      return {
        ...t,
        isMissing: !pl || !snd?.path,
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
      hasLibraryPlaylists: game.playlists.contents.length > 0,
      shortOnly: this.shortOnly,
      tracks,
      librarySearch: this.librarySearch,
      iconChoices,
      iconPickerOpen: this.iconPickerOpen,
      selectedIconLabel: selectedIcon?.label ?? game.i18n.localize("FAM.Common.CustomIcon"),
      isInterface: this.draft.channel === "interface",
      isEnvironment: this.draft.channel === "environment",
      isMusic: this.draft.channel === "music",
      isPreviewing: AudioEngine.isPreviewingStinger
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const root = this.element;

    root.querySelector('input[name="name"]')?.addEventListener("input", ev => {
      this.draft.name = ev.currentTarget.value;
      this.#dirty = true;
      if (!this.#iconManuallyPicked) {
        const suggested = suggestIconForName(this.draft.name);
        if (suggested && suggested !== this.draft.icon) {
          this.draft.icon = suggested;
          const choice = ICON_CHOICES.find(ic => ic.value === suggested);
          const trigger = root.querySelector(".fam-icon-picker-trigger");
          const iconEl = trigger?.querySelector("i:first-child");
          const labelEl = trigger?.querySelector("span");
          if (iconEl) iconEl.className = suggested;
          if (labelEl && choice) labelEl.textContent = choice.label;
        }
      }
    });
    root.querySelector('select[name="categoryId"]')?.addEventListener("change", ev => {
      this.draft.categoryId = ev.currentTarget.value;
      this.#dirty = true;
    });
    root.querySelector('select[name="channel"]')?.addEventListener("change", ev => {
      this.draft.channel = ev.currentTarget.value;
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
    root.querySelector('input[name="color"]')?.addEventListener("input", ev => {
      this.draft.color = ev.currentTarget.value;
      this.#dirty = true;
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

    root.querySelector('input[name="stingerShortOnly"]')?.addEventListener("change", ev => {
      this.shortOnly = ev.currentTarget.checked;
      this.render({ force: false });
    });

    for (const details of root.querySelectorAll("details.fam-lib-playlist[data-playlist-id]")) {
      details.addEventListener("toggle", ev => {
        const plId = ev.currentTarget.dataset.playlistId;
        if (!plId) return;
        if (ev.currentTarget.open) this.openLibraryPlaylistIds.add(plId);
        else this.openLibraryPlaylistIds.delete(plId);
      });
    }

    this.#unbindPickerDismiss();
    if (this.iconPickerOpen) {
      this.#outsideClickHandler = ev => {
        const picker = this.element?.querySelector(".fam-icon-picker");
        if (picker && !picker.contains(ev.target)) {
          this.iconPickerOpen = false;
          this.#unbindPickerDismiss();
          this.render({ force: false });
        }
      };
      this.#escapeHandler = ev => {
        if (ev.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation();
          this.iconPickerOpen = false;
          this.#unbindPickerDismiss();
          this.render({ force: false });
        }
      };
      document.addEventListener("pointerdown", this.#outsideClickHandler, true);
      document.addEventListener("keydown", this.#escapeHandler, true);
    }

    // Per-track delay (seconds)
    for (const input of root.querySelectorAll(".fam-stinger-delay")) {
      input.addEventListener("input", ev => {
        const trackId = ev.currentTarget.dataset.trackId;
        const val = Math.clamp(Number(ev.currentTarget.value) || 0, 0, 60);
        const track = this.draft.tracks.find(t => t.id === trackId);
        if (track) {
          track.delaySec = val;
          this.#dirty = true;
        }
      });
    }

    // Per-track volume slider
    for (const slider of root.querySelectorAll(".fam-stinger-vol")) {
      slider.addEventListener("input", ev => {
        const trackId = ev.currentTarget.dataset.trackId;
        const sliderVal = Number(ev.currentTarget.value);
        const volume = sliderToVolume(sliderVal);
        const track = this.draft.tracks.find(t => t.id === trackId);
        if (track) {
          track.volume = volume;
          this.#dirty = true;
        }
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
    this.#iconManuallyPicked = true;
    this.#dirty = true;
    this.render();
  }

  static #onPreviewLibraryTrack(event, target) {
    const { playlistId, soundId } = target.dataset;
    if (playlistId && soundId) AudioEngine.toggleLibraryTrackPreview(playlistId, soundId);
  }

  static #onAddTrack(event, target) {
    const { playlistId, soundId } = target.dataset;
    if (!playlistId || !soundId) return;
    const sound = game.playlists.get(playlistId)?.sounds.get(soundId);

    // Auto-fill stinger name if still empty
    if (!this.draft.name && sound?.name) {
      this.draft.name = sound.name;
      if (!this.#iconManuallyPicked) {
        const suggested = suggestIconForName(sound.name);
        if (suggested) this.draft.icon = suggested;
      }
    }

    this.draft.tracks.push({
      id: `str_${foundry.utils.randomID(8)}`,
      playlistId,
      soundId,
      delaySec: 0,
      volume: sound?.volume ?? 0.9
    });
    this.#dirty = true;
    this.render();
  }

  static #onRemoveTag(event, target) {
    const tag = target.dataset.tag;
    this.draft.tags = this.draft.tags.filter(t => t !== tag);
    this.#dirty = true;
    this.render({ force: false });
  }

  static #onRemoveTrack(event, target) {
    const trackId = target.dataset.trackId;
    this.draft.tracks = this.draft.tracks.filter(t => t.id !== trackId);
    this.#dirty = true;
    this.render();
  }

  static #onPreview() {
    if (AudioEngine.isPreviewingStinger) {
      AudioEngine.stopPreviewStingers();
      this.render();
      return;
    }
    if (!this.draft.tracks.length) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.PreviewEmptyStinger"));
      return;
    }
    AudioEngine.playStingerData(this.draft, { broadcast: false });
    this.render();
  }

  static async #onSave() {
    const name = (this.draft.name || "").trim();
    if (!name) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.NameRequiredStinger"));
      this.element?.querySelector('input[name="name"]')?.focus();
      return;
    }
    if (!this.draft.tracks.length) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.TracksRequiredStinger"));
      return;
    }

    const pendingTag = this.element?.querySelector('input[name="tagEntry"]')?.value?.trim().replace(/^#/, "").toLowerCase();
    if (pendingTag && !this.draft.tags.includes(pendingTag)) {
      this.draft.tags.push(pendingTag);
    }

    const saved = await AudioManagerStore.saveStinger({
      id: this.draft.id,
      name,
      categoryId: this.draft.categoryId,
      tags: this.draft.tags,
      channel: this.draft.channel,
      icon: this.draft.icon,
      color: this.draft.color,
      tracks: this.draft.tracks
    });

    ui.notifications.info(game.i18n.format("FAM.Notifications.Saved", { name: saved.name }));
    this.#dirty = false;
    this.close({ skipDirtyCheck: true });
  }

  static #onCancel() {
    this.close();
  }
}
