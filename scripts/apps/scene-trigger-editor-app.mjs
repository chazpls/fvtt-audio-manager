import { MODULE_ID } from "../constants.mjs";
import { AudioManagerStore } from "../store.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

const SOUNDSCAPE_DRAG_MIME = "application/x-fam-soundscape-id";

const COMBAT_MODE_CYCLE = ["replacePrimary", "replaceAll", "layer"];

const COMBAT_MODE_META = {
  replacePrimary: {
    labelKey: "FAM.Automation.CombatModeReplacePrimary",
    cssClass: "fam-badge-tr",
    title: "Replaces the active Primary soundscape while keeping Layers playing (click to cycle)"
  },
  replaceAll: {
    labelKey: "FAM.Automation.CombatModeReplaceAll",
    cssClass: "fam-badge-combat",
    title: "Replaces all active soundscapes (Primary and Layers) (click to cycle)"
  },
  layer: {
    labelKey: "FAM.Soundscapes.Layer",
    cssClass: "fam-badge-ts",
    title: "Layers on top of active soundscapes without stopping them (click to cycle)"
  }
};

/**
 * Three-column modal editor for configuring per-Scene audio triggers:
 * - Left:   Searchable & filterable Scenes Library
 * - Center: Split into Scene Activation (top) & Combat Start (bottom) drop zones
 * - Right:  Searchable Soundscapes Library (drag into either zone or click +)
 */
export class SceneTriggerEditorApp extends HandlebarsApplicationMixin(ApplicationV2) {
  /**
   * @param {string|null} sceneId  Existing scene ID when editing, or null when adding
   * @param {object} [options]
   */
  constructor(sceneId = null, options = {}) {
    const id = sceneId ? `fam-scene-trigger-editor-${sceneId}` : "fam-scene-trigger-editor-new";
    super({ ...options, id });

    const existing = sceneId ? AudioManagerStore.getTriggers().scenes?.[sceneId] : null;
    this.originalSceneId = sceneId || null;
    this.selectedSceneId = sceneId || "";
    this.activationIds = existing ? [...(existing.activation ?? [])] : [];
    this.combatItems = existing ? foundry.utils.deepClone(existing.combat?.items ?? []) : [];
    this.activeZone = "activation";
    this.sceneSearch = "";
    this.soundscapeSearch = "";
    this.navOnly = false;
    this.#dirty = false;
  }

  #dirty;

  static DEFAULT_OPTIONS = {
    classes: ["fam-window", "fam-editor-window"],
    position: {
      width: 980,
      height: 600
    },
    window: {
      resizable: true,
      icon: "fa-solid fa-map"
    },
    actions: {
      selectScene: SceneTriggerEditorApp.#onSelectScene,
      selectZone: SceneTriggerEditorApp.#onSelectZone,
      cycleCombatItemMode: SceneTriggerEditorApp.#onCycleCombatItemMode,
      addSoundscape: SceneTriggerEditorApp.#onAddSoundscape,
      moveSoundscapeUp: SceneTriggerEditorApp.#onMoveSoundscapeUp,
      moveSoundscapeDown: SceneTriggerEditorApp.#onMoveSoundscapeDown,
      removeSoundscape: SceneTriggerEditorApp.#onRemoveSoundscape,
      save: SceneTriggerEditorApp.#onSave,
      cancel: SceneTriggerEditorApp.#onCancel
    }
  };

  static PARTS = {
    body: {
      template: `modules/${MODULE_ID}/templates/scene-trigger-editor.hbs`,
      scrollable: [
        ".fam-editor-col:nth-child(1) .fam-col-scroll",
        ".fam-sc-dropzone[data-zone='activation'] .fam-col-scroll",
        ".fam-sc-dropzone[data-zone='combat'] .fam-col-scroll",
        ".fam-editor-col:nth-child(3) .fam-col-scroll"
      ]
    }
  };

  get title() {
    return game.i18n.localize(
      this.originalSceneId ? "FAM.Automation.EditSceneTrigger" : "FAM.Automation.AddSceneTrigger"
    );
  }

  #addSoundscapeToZone(zone, id) {
    if (!id) return false;
    if (zone === "combat") {
      if (this.combatItems.some(i => i.id === id)) return false;
      const defaultMode = this.combatItems.length === 0 ? "replacePrimary" : "layer";
      this.combatItems.push({ id, mode: defaultMode });
      return true;
    }
    if (this.activationIds.includes(id)) return false;
    this.activationIds.push(id);
    return true;
  }

  async _prepareContext() {
    const triggers = AudioManagerStore.getTriggers();
    const categories = AudioManagerStore.getCategories();
    const catMap = new Map(categories.map(c => [c.id, c]));
    const allSoundscapes = AudioManagerStore.getSoundscapes().sort((a, b) => a.name.localeCompare(b.name));
    const scMap = new Map(allSoundscapes.map(sc => [sc.id, sc]));

    // Left: Filtered Scenes Library
    const sceneQ = this.sceneSearch.trim().toLowerCase();
    const scenes = game.scenes.contents
      .filter(s => {
        if (this.navOnly && !s.navigation) return false;
        if (!sceneQ) return true;
        return s.name.toLowerCase().includes(sceneQ) || (s.navName?.toLowerCase().includes(sceneQ) ?? false);
      })
      .sort((a, b) => {
        if (a.active !== b.active) return a.active ? -1 : 1;
        if (a.navigation !== b.navigation) return a.navigation ? -1 : 1;
        return a.name.localeCompare(b.name);
      })
      .map(s => {
        const cfg = triggers.scenes?.[s.id];
        const hasAny = Boolean(cfg && ((cfg.activation?.length ?? 0) > 0 || (cfg.combat?.items?.length ?? 0) > 0));
        return {
          id: s.id,
          name: s.name,
          active: s.active,
          navigation: s.navigation,
          selected: s.id === this.selectedSceneId,
          hasTrigger: hasAny && s.id !== this.originalSceneId
        };
      });

    const selectedScene = this.selectedSceneId ? game.scenes.get(this.selectedSceneId) : null;

    const activationSoundscapes = this.activationIds.map((id, index) => {
      const sc = scMap.get(id);
      const cat = sc ? catMap.get(sc.categoryId) : null;
      return {
        id,
        index,
        isFirst: index === 0,
        isLast: index === this.activationIds.length - 1,
        name: sc?.name ?? game.i18n.localize("FAM.Common.Missing"),
        categoryColor: cat?.color ?? "#64748b",
        isPrimary: index === 0
      };
    });

    const combatSoundscapes = this.combatItems.map((item, index) => {
      const sc = scMap.get(item.id);
      const cat = sc ? catMap.get(sc.categoryId) : null;
      const meta = COMBAT_MODE_META[item.mode] ?? COMBAT_MODE_META.replacePrimary;
      return {
        id: item.id,
        index,
        isFirst: index === 0,
        isLast: index === this.combatItems.length - 1,
        name: sc?.name ?? game.i18n.localize("FAM.Common.Missing"),
        categoryColor: cat?.color ?? "#64748b",
        mode: item.mode,
        modeLabel: game.i18n.localize(meta.labelKey),
        modeCssClass: meta.cssClass,
        modeTitle: meta.title
      };
    });

    // Right: Searchable Soundscapes Library
    const activeIds = this.activeZone === "combat"
      ? this.combatItems.map(i => i.id)
      : this.activationIds;
    const scQ = this.soundscapeSearch.trim().toLowerCase().replace(/^#/, "");
    const librarySoundscapes = allSoundscapes
      .filter(sc => {
        if (!scQ) return true;
        const inName = sc.name.toLowerCase().includes(scQ);
        const inTags = (sc.tags ?? []).some(t => t.includes(scQ));
        return inName || inTags;
      })
      .map(sc => {
        const cat = catMap.get(sc.categoryId);
        return {
          id: sc.id,
          name: sc.name,
          categoryColor: cat?.color ?? "#64748b",
          categoryIcon: cat?.icon ?? "fa-solid fa-music",
          inActiveZone: activeIds.includes(sc.id)
        };
      });

    return {
      scenes,
      sceneSearch: this.sceneSearch,
      soundscapeSearch: this.soundscapeSearch,
      navOnly: this.navOnly,
      selectedSceneName: selectedScene?.name ?? null,
      activeZoneIsActivation: this.activeZone === "activation",
      activeZoneIsCombat: this.activeZone === "combat",
      activationSoundscapes,
      combatSoundscapes,
      librarySoundscapes
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const root = this.element;

    const bindDebouncedSearch = (selector, prop) => {
      const input = root.querySelector(selector);
      if (!input) return;
      const rerender = foundry.utils.debounce(pos => {
        if (!this.rendered) return;
        this.render({ force: false }).then(() => {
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

    bindDebouncedSearch('input[name="sceneSearch"]', "sceneSearch");
    bindDebouncedSearch('input[name="soundscapeSearch"]', "soundscapeSearch");

    root.querySelector('input[name="navOnly"]')?.addEventListener("change", ev => {
      this.navOnly = ev.currentTarget.checked;
      this.render({ force: false });
    });

    // Drag start on Soundscapes Library items
    for (const item of root.querySelectorAll(".fam-sc-lib-item[data-soundscape-id]")) {
      item.addEventListener("dragstart", ev => {
        const scId = ev.currentTarget.dataset.soundscapeId;
        ev.dataTransfer.setData(SOUNDSCAPE_DRAG_MIME, scId);
        ev.dataTransfer.setData("text/plain", scId);
        ev.dataTransfer.effectAllowed = "copy";
      });
    }

    // Bind both drop zones (activation & combat)
    for (const dropZone of root.querySelectorAll(".fam-sc-dropzone[data-zone]")) {
      const zone = dropZone.dataset.zone;
      dropZone.addEventListener("dragover", ev => {
        if (!ev.dataTransfer.types.includes(SOUNDSCAPE_DRAG_MIME)) return;
        ev.preventDefault();
        ev.dataTransfer.dropEffect = "copy";
        dropZone.classList.add("is-dragover");
      });
      dropZone.addEventListener("dragleave", ev => {
        if (!dropZone.contains(ev.relatedTarget)) {
          dropZone.classList.remove("is-dragover");
        }
      });
      dropZone.addEventListener("drop", ev => {
        ev.preventDefault();
        dropZone.classList.remove("is-dragover");
        const scId = ev.dataTransfer.getData(SOUNDSCAPE_DRAG_MIME);
        if (this.#addSoundscapeToZone(zone, scId)) {
          this.activeZone = zone;
          this.#dirty = true;
          this.render();
        }
      });
    }
  }

  static #onSelectScene(event, target) {
    const sceneId = target.dataset.sceneId;
    if (!sceneId) return;
    this.selectedSceneId = sceneId;

    if (!this.originalSceneId && !this.#dirty) {
      const existing = AudioManagerStore.getTriggers().scenes?.[sceneId];
      this.activationIds = existing ? [...(existing.activation ?? [])] : [];
      this.combatItems = existing ? foundry.utils.deepClone(existing.combat?.items ?? []) : [];
    }
    this.render();
  }

  static #onSelectZone(event, target) {
    const zone = target.dataset.zone;
    if (zone === "activation" || zone === "combat") {
      this.activeZone = zone;
      this.render();
    }
  }

  static #onCycleCombatItemMode(event, target) {
    const id = target.dataset.soundscapeId;
    const item = this.combatItems.find(i => i.id === id);
    if (!item) return;
    const idx = COMBAT_MODE_CYCLE.indexOf(item.mode);
    item.mode = COMBAT_MODE_CYCLE[(idx + 1) % COMBAT_MODE_CYCLE.length];
    this.#dirty = true;
    this.render();
  }

  static #onAddSoundscape(event, target) {
    const id = target.dataset.soundscapeId;
    if (this.#addSoundscapeToZone(this.activeZone, id)) {
      this.#dirty = true;
      this.render();
    }
  }

  static #onMoveSoundscapeUp(event, target) {
    const zone = target.dataset.zone || "activation";
    const list = zone === "combat" ? this.combatItems : this.activationIds;
    const idx = Number(target.dataset.index);
    if (idx > 0 && idx < list.length) {
      const [moved] = list.splice(idx, 1);
      list.splice(idx - 1, 0, moved);
      this.#dirty = true;
      this.render();
    }
  }

  static #onMoveSoundscapeDown(event, target) {
    const zone = target.dataset.zone || "activation";
    const list = zone === "combat" ? this.combatItems : this.activationIds;
    const idx = Number(target.dataset.index);
    if (idx >= 0 && idx < list.length - 1) {
      const [moved] = list.splice(idx, 1);
      list.splice(idx + 1, 0, moved);
      this.#dirty = true;
      this.render();
    }
  }

  static #onRemoveSoundscape(event, target) {
    const zone = target.dataset.zone || "activation";
    const id = target.dataset.soundscapeId;
    if (zone === "combat") {
      this.combatItems = this.combatItems.filter(i => i.id !== id);
    } else {
      this.activationIds = this.activationIds.filter(scId => scId !== id);
    }
    this.#dirty = true;
    this.render();
  }

  static async #onSave() {
    if (!this.selectedSceneId) {
      ui.notifications.warn(game.i18n.localize("FAM.Automation.SelectSceneRequired"));
      return;
    }
    if (this.activationIds.length === 0 && this.combatItems.length === 0) {
      ui.notifications.warn(game.i18n.localize("FAM.Automation.AddSoundscapeRequired"));
      return;
    }

    if (this.originalSceneId && this.originalSceneId !== this.selectedSceneId) {
      await AudioManagerStore.setSceneTrigger(this.originalSceneId, null);
    }

    await AudioManagerStore.setSceneTrigger(this.selectedSceneId, {
      activation: this.activationIds,
      combat: { items: this.combatItems }
    });

    const sceneName = game.scenes.get(this.selectedSceneId)?.name ?? "Scene";
    ui.notifications.info(game.i18n.format("FAM.Notifications.Saved", { name: sceneName }));
    this.close();
  }

  static #onCancel() {
    this.close();
  }
}
