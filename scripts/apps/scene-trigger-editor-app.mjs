import { MODULE_ID } from "../constants.mjs";
import { AudioManagerStore } from "../store.mjs";

const { ApplicationV2, DialogV2, HandlebarsApplicationMixin } = foundry.applications.api;

const SOUNDSCAPE_DRAG_MIME = "application/x-fam-soundscape-id";

const COMBAT_MODE_CYCLE = ["replacePrimary", "replaceAll", "layer"];

const COMBAT_MODE_META = {
  replacePrimary: {
    labelKey: "FAM.Automation.CombatModeReplacePrimary",
    cssClass: "fam-badge-tr",
    titleKey: "FAM.Automation.CombatModeTooltipPrimary"
  },
  replaceAll: {
    labelKey: "FAM.Automation.CombatModeReplaceAll",
    cssClass: "fam-badge-combat",
    titleKey: "FAM.Automation.CombatModeTooltipAll"
  },
  layer: {
    labelKey: "FAM.Soundscapes.Layer",
    cssClass: "fam-badge-ts",
    titleKey: "FAM.Automation.CombatModeTooltipLayer"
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
    const isGlobalCombat = Boolean(options.globalCombat);
    const id = isGlobalCombat
      ? "fam-default-combat-trigger-editor"
      : (sceneId ? `fam-scene-trigger-editor-${sceneId}` : "fam-scene-trigger-editor-new");
    const mergedOptions = {
      ...options,
      id,
      position: {
        ...(options.position ?? {}),
        width: isGlobalCombat ? 740 : 980,
        height: isGlobalCombat ? 560 : 600
      },
      window: {
        ...(options.window ?? {}),
        icon: isGlobalCombat ? "fa-solid fa-swords" : "fa-solid fa-map"
      }
    };
    super(mergedOptions);

    this.isGlobalCombat = isGlobalCombat;
    if (isGlobalCombat) {
      const combatCfg = AudioManagerStore.getTriggers().combat;
      this.originalSceneId = null;
      this.selectedSceneId = "";
      this.activationIds = [];
      this.combatItems = foundry.utils.deepClone(combatCfg?.items ?? []);
      this.activeZone = "combat";
    } else {
      const existing = sceneId ? AudioManagerStore.getTriggers().scenes?.[sceneId] : null;
      this.originalSceneId = sceneId || null;
      this.selectedSceneId = sceneId || "";
      this.activationIds = existing ? [...(existing.activation ?? [])] : [];
      this.combatItems = existing ? foundry.utils.deepClone(existing.combat?.items ?? []) : [];
      this.activeZone = "activation";
    }
    this.sceneSearch = "";
    this.soundscapeSearch = "";
    this.selectedTrackSetCategory = "";
    this.navOnly = false;
    this.#loadedExistingSceneId = null;
    this.#dirty = false;
  }

  #loadedExistingSceneId;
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
      selectTrackSetCategory: SceneTriggerEditorApp.#onSelectTrackSetCategory,
      addSoundscape: SceneTriggerEditorApp.#onAddSoundscape,
      removeSoundscape: SceneTriggerEditorApp.#onRemoveSoundscape,
      save: SceneTriggerEditorApp.#onSave,
      cancel: SceneTriggerEditorApp.#onCancel
    }
  };

  static PARTS = {
    body: {
      template: `modules/${MODULE_ID}/templates/scene-trigger-editor.hbs`,
      scrollable: [
        ".fam-col-scenes .fam-col-scroll",
        ".fam-col-tracksets .fam-col-scroll",
        ".fam-sc-dropzone[data-zone='activation'] .fam-col-scroll",
        ".fam-sc-dropzone[data-zone='combat'] .fam-col-scroll"
      ]
    }
  };

  get title() {
    if (this.isGlobalCombat) {
      return game.i18n.localize("FAM.Automation.EditDefaultCombatTrigger");
    }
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
    const trackSetCategories = AudioManagerStore.getCategories("soundscape").map(c => ({
      ...c,
      active: c.id === this.selectedTrackSetCategory
    }));
    const catMap = new Map(categories.map(c => [c.id, c]));
    const allTrackSets = AudioManagerStore.getTrackSets().sort((a, b) => a.name.localeCompare(b.name));
    const tsMap = new Map(allTrackSets.map(ts => [ts.id, ts]));
    const scMap = new Map(AudioManagerStore.getSoundscapes().map(sc => [sc.id, sc]));
    const resolveNameAndCat = id => {
      const ts = tsMap.get(id);
      if (ts) {
        const cat = catMap.get(ts.categoryId);
        return {
          name: ts.name,
          categoryColor: cat?.color ?? "#64748b",
          categoryName: cat?.name ?? ""
        };
      }
      const sc = scMap.get(id);
      if (sc) {
        return {
          name: sc.name,
          categoryColor: "#64748b",
          categoryName: game.i18n.localize("FAM.Tabs.Soundscapes")
        };
      }
      return {
        name: game.i18n.localize("FAM.Common.Missing"),
        categoryColor: "#64748b",
        categoryName: ""
      };
    };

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
      const info = resolveNameAndCat(id);
      return {
        id,
        index,
        isFirst: index === 0,
        isLast: index === this.activationIds.length - 1,
        name: info.name,
        categoryColor: info.categoryColor,
        categoryName: info.categoryName,
        isPrimary: index === 0
      };
    });

    const combatSoundscapes = this.combatItems.map((item, index) => {
      const info = resolveNameAndCat(item.id);
      const meta = COMBAT_MODE_META[item.mode] ?? COMBAT_MODE_META.replacePrimary;
      return {
        id: item.id,
        index,
        isFirst: index === 0,
        isLast: index === this.combatItems.length - 1,
        name: info.name,
        categoryColor: info.categoryColor,
        mode: item.mode,
        isReplacePrimary: item.mode === "replacePrimary",
        isReplaceAll: item.mode === "replaceAll",
        isLayer: item.mode === "layer",
        modeLabel: game.i18n.localize(meta.labelKey),
        modeCssClass: meta.cssClass,
        modeTitle: game.i18n.localize(meta.titleKey)
      };
    });

    // Middle: Searchable Track Sets Library with explicit per-zone quick-add state
    const activationSet = new Set(this.activationIds);
    const combatSet = new Set(this.combatItems.map(i => i.id));
    const scQ = this.soundscapeSearch.trim().toLowerCase().replace(/^#/, "");
    const reusableTrackSets = allTrackSets.filter(ts => !ts.presetOnly);
    const librarySoundscapes = reusableTrackSets
      .filter(ts => {
        if (this.selectedTrackSetCategory && ts.categoryId !== this.selectedTrackSetCategory) return false;
        if (!scQ) return true;
        const inName = ts.name.toLowerCase().includes(scQ);
        const inTags = (ts.tags ?? []).some(t => t.includes(scQ));
        return inName || inTags;
      })
      .map(ts => {
        const cat = catMap.get(ts.categoryId);
        return {
          id: ts.id,
          name: ts.name,
          categoryColor: cat?.color ?? "#64748b",
          categoryIcon: cat?.icon ?? "fa-solid fa-music",
          inActivation: activationSet.has(ts.id),
          inCombat: combatSet.has(ts.id)
        };
      });

    return {
      isGlobalCombat: this.isGlobalCombat,
      canAddToCombat: this.isGlobalCombat || Boolean(selectedScene),
      scenes,
      sceneSearch: this.sceneSearch,
      soundscapeSearch: this.soundscapeSearch,
      selectedTrackSetCategory: this.selectedTrackSetCategory,
      trackSetCategories,
      navOnly: this.navOnly,
      hasSelectedScene: Boolean(selectedScene),
      selectedSceneName: selectedScene?.name ?? null,
      activationSoundscapes,
      combatSoundscapes,
      hasAnyTrackSets: reusableTrackSets.length > 0,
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

    for (const sel of root.querySelectorAll(".fam-combat-mode-select")) {
      sel.addEventListener("change", ev => {
        const scId = ev.currentTarget.dataset.soundscapeId;
        const item = this.combatItems.find(i => i.id === scId);
        if (!item) return;
        const nextMode = ev.currentTarget.value;
        if (!COMBAT_MODE_CYCLE.includes(nextMode)) return;
        item.mode = nextMode;
        const meta = COMBAT_MODE_META[nextMode] ?? COMBAT_MODE_META.replacePrimary;
        ev.currentTarget.title = game.i18n.localize(meta.titleKey);
        this.#dirty = true;
      });
    }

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
        if (!this.isGlobalCombat && !this.selectedSceneId) return;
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
        if (!this.isGlobalCombat && !this.selectedSceneId) return;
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

  static async #onSelectScene(event, target) {
    const sceneId = target.dataset.sceneId;
    if (!sceneId || sceneId === this.selectedSceneId) return;

    if (this.originalSceneId && sceneId !== this.originalSceneId) {
      const fromName = game.scenes.get(this.originalSceneId)?.name ?? "Scene";
      const toName = game.scenes.get(sceneId)?.name ?? "Scene";
      const confirmed = await DialogV2.confirm({
        window: { title: game.i18n.localize("FAM.Automation.SwitchSceneTitle") },
        content: `<p>${game.i18n.format("FAM.Automation.SwitchSceneConfirm", {
          from: foundry.utils.escapeHTML(fromName),
          to: foundry.utils.escapeHTML(toName)
        })}</p>`
      });
      if (!confirmed) return;
      this.#dirty = true;
    }

    if (!this.originalSceneId && this.#dirty && this.selectedSceneId && this.selectedSceneId !== sceneId) {
      const fromName = game.scenes.get(this.selectedSceneId)?.name ?? "Scene";
      const toName = game.scenes.get(sceneId)?.name ?? "Scene";
      const confirmed = await DialogV2.confirm({
        window: { title: game.i18n.localize("FAM.Automation.SwitchSceneTitle") },
        content: `<p>${game.i18n.format("FAM.Automation.SwitchSceneConfirm", {
          from: foundry.utils.escapeHTML(fromName),
          to: foundry.utils.escapeHTML(toName)
        })}</p>`
      });
      if (!confirmed) return;
    }

    this.selectedSceneId = sceneId;

    if (!this.originalSceneId && !this.#dirty) {
      const existing = AudioManagerStore.getTriggers().scenes?.[sceneId];
      this.activationIds = existing ? [...(existing.activation ?? [])] : [];
      this.combatItems = existing ? foundry.utils.deepClone(existing.combat?.items ?? []) : [];
      this.#loadedExistingSceneId = existing ? sceneId : null;
    }
    this.render();
  }

  static #onSelectTrackSetCategory(event, target) {
    this.selectedTrackSetCategory = target.dataset.categoryId || "";
    this.render({ force: false });
  }

  static #onAddSoundscape(event, target) {
    const id = target.dataset.soundscapeId;
    const zone = target.dataset.zone || this.activeZone;
    if (this.#addSoundscapeToZone(zone, id)) {
      this.activeZone = zone;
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
    if (this.isGlobalCombat) {
      await AudioManagerStore.setCombatTrigger({
        items: this.combatItems,
        soundscapeId: ""
      });
      ui.notifications.info(game.i18n.format("FAM.Notifications.Saved", {
        name: game.i18n.localize("FAM.Automation.DefaultCombatTrigger")
      }));
      this.#dirty = false;
      this.close({ skipDirtyCheck: true });
      return;
    }

    if (!this.selectedSceneId) {
      ui.notifications.warn(game.i18n.localize("FAM.Automation.SelectSceneRequired"));
      return;
    }
    if (this.activationIds.length === 0 && this.combatItems.length === 0) {
      ui.notifications.warn(game.i18n.localize("FAM.Automation.AddSoundscapeRequired"));
      return;
    }

    const targetExisting = AudioManagerStore.getTriggers().scenes?.[this.selectedSceneId];
    const targetHasTriggers = Boolean(
      targetExisting
      && ((targetExisting.activation?.length ?? 0) > 0 || (targetExisting.combat?.items?.length ?? 0) > 0)
    );
    if (targetHasTriggers && this.selectedSceneId !== this.originalSceneId && this.selectedSceneId !== this.#loadedExistingSceneId) {
      const targetName = game.scenes.get(this.selectedSceneId)?.name ?? "Scene";
      const confirmed = await DialogV2.confirm({
        window: { title: game.i18n.localize("FAM.Automation.OverwriteSceneTitle") },
        content: `<p>${game.i18n.format("FAM.Automation.OverwriteSceneConfirm", { name: foundry.utils.escapeHTML(targetName) })}</p>`
      });
      if (!confirmed) return;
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
    this.#dirty = false;
    this.close({ skipDirtyCheck: true });
  }

  static #onCancel() {
    this.close();
  }
}
