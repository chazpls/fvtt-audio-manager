import {
  DEFAULT_CATEGORIES,
  DEFAULT_FADE_MS,
  DEFAULT_RUNTIME_STATE,
  DEFAULT_TRIGGERS,
  HOOKS,
  MODULE_ID,
  SETTINGS
} from "./constants.mjs";

/**
 * World-settings persistence layer for Foundry Audio Manager.
 */
export class AudioManagerStore {
  static registerSettings() {
    game.settings.register(MODULE_ID, SETTINGS.CATEGORIES, {
      scope: "world",
      config: false,
      type: Array,
      default: foundry.utils.deepClone(DEFAULT_CATEGORIES),
      onChange: () => Hooks.callAll(HOOKS.DATA_CHANGED, { key: SETTINGS.CATEGORIES })
    });

    game.settings.register(MODULE_ID, SETTINGS.TRACK_SETS, {
      scope: "world",
      config: false,
      type: Array,
      default: [],
      onChange: () => Hooks.callAll(HOOKS.DATA_CHANGED, { key: SETTINGS.TRACK_SETS })
    });

    game.settings.register(MODULE_ID, SETTINGS.SOUNDSCAPES, {
      scope: "world",
      config: false,
      type: Array,
      default: [],
      onChange: () => Hooks.callAll(HOOKS.DATA_CHANGED, { key: SETTINGS.SOUNDSCAPES })
    });

    game.settings.register(MODULE_ID, SETTINGS.STINGERS, {
      scope: "world",
      config: false,
      type: Array,
      default: [],
      onChange: () => Hooks.callAll(HOOKS.DATA_CHANGED, { key: SETTINGS.STINGERS })
    });

    game.settings.register(MODULE_ID, SETTINGS.TRIGGERS, {
      scope: "world",
      config: false,
      type: Object,
      default: foundry.utils.deepClone(DEFAULT_TRIGGERS),
      onChange: () => Hooks.callAll(HOOKS.DATA_CHANGED, { key: SETTINGS.TRIGGERS })
    });

    game.settings.register(MODULE_ID, SETTINGS.RUNTIME_STATE, {
      scope: "world",
      config: false,
      type: Object,
      default: foundry.utils.deepClone(DEFAULT_RUNTIME_STATE),
      onChange: () => Hooks.callAll(HOOKS.STATE_CHANGED)
    });
  }

  /* -------------------------------------------- */
  /*  Categories                                  */
  /* -------------------------------------------- */

  static getCategories() {
    const raw = game.settings.get(MODULE_ID, SETTINGS.CATEGORIES) ?? DEFAULT_CATEGORIES;
    return foundry.utils.deepClone(raw).sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
  }

  static async saveCategory(category) {
    const list = this.getCategories();
    const id = category.id || `cat_${foundry.utils.randomID(8)}`;
    const entry = {
      id,
      name: (category.name || "Untitled").trim(),
      icon: (category.icon || "fa-solid fa-folder").trim(),
      color: category.color || "#6366f1",
      sort: Number.isFinite(category.sort) ? category.sort : (list.length + 1) * 10
    };
    const idx = list.findIndex(c => c.id === id);
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);
    await game.settings.set(MODULE_ID, SETTINGS.CATEGORIES, list);
    return entry;
  }

  static async deleteCategory(categoryId) {
    const list = this.getCategories().filter(c => c.id !== categoryId);
    await game.settings.set(MODULE_ID, SETTINGS.CATEGORIES, list);

    // Clear categoryId from soundscapes and stingers referencing it
    const soundscapes = this.getSoundscapes();
    let scChanged = false;
    for (const sc of soundscapes) {
      if (sc.categoryId === categoryId) {
        sc.categoryId = "";
        scChanged = true;
      }
    }
    if (scChanged) await game.settings.set(MODULE_ID, SETTINGS.SOUNDSCAPES, soundscapes);

    const stingers = this.getStingers();
    let stChanged = false;
    for (const st of stingers) {
      if (st.categoryId === categoryId) {
        st.categoryId = "";
        stChanged = true;
      }
    }
    if (stChanged) await game.settings.set(MODULE_ID, SETTINGS.STINGERS, stingers);
  }

  /* -------------------------------------------- */
  /*  Track Sets (Reusable Virtual Playlists)     */
  /* -------------------------------------------- */

  static getTrackSets() {
    const raw = game.settings.get(MODULE_ID, SETTINGS.TRACK_SETS) ?? [];
    return foundry.utils.deepClone(raw);
  }

  static getTrackSet(id) {
    return this.getTrackSets().find(ts => ts.id === id) ?? null;
  }

  static async saveTrackSet(data) {
    const list = this.getTrackSets();
    const id = data.id || `ts_${foundry.utils.randomID(8)}`;
    const entry = {
      id,
      name: (data.name || "Untitled Track Set").trim(),
      mode: data.mode === "sequential" ? "sequential" : "shuffle",
      tracks: (data.tracks ?? [])
        .filter(t => t?.playlistId && t?.soundId)
        .map(t => ({ playlistId: t.playlistId, soundId: t.soundId }))
    };

    const idx = list.findIndex(ts => ts.id === id);
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);

    await game.settings.set(MODULE_ID, SETTINGS.TRACK_SETS, list);
    return entry;
  }

  static async deleteTrackSet(id) {
    const list = this.getTrackSets().filter(ts => ts.id !== id);
    await game.settings.set(MODULE_ID, SETTINGS.TRACK_SETS, list);

    // Remove references from any soundscapes using this Track Set
    const soundscapes = this.getSoundscapes();
    let changed = false;
    for (const sc of soundscapes) {
      const before = sc.items?.length ?? 0;
      sc.items = (sc.items ?? []).filter(i => !(i.type === "trackset" && i.trackSetId === id));
      if (sc.items.length !== before) changed = true;
    }
    if (changed) await game.settings.set(MODULE_ID, SETTINGS.SOUNDSCAPES, soundscapes);

    // Clean up any runtime tracking state for this Track Set
    const state = this.getRuntimeState();
    if (state.trackSetState && id in state.trackSetState) {
      delete state.trackSetState[id];
      await this.setRuntimeState(state);
    }
  }

  /* -------------------------------------------- */
  /*  Soundscapes                                 */
  /* -------------------------------------------- */

  static getSoundscapes() {
    const raw = game.settings.get(MODULE_ID, SETTINGS.SOUNDSCAPES) ?? [];
    return foundry.utils.deepClone(raw);
  }

  static getSoundscape(id) {
    return this.getSoundscapes().find(s => s.id === id) ?? null;
  }

  static async saveSoundscape(data) {
    const list = this.getSoundscapes();
    const id = data.id || `sc_${foundry.utils.randomID(8)}`;
    const entry = {
      id,
      name: (data.name || "Untitled Soundscape").trim(),
      categoryId: data.categoryId || "",
      tags: Array.isArray(data.tags)
        ? data.tags.map(t => String(t).trim().toLowerCase()).filter(Boolean)
        : String(data.tags || "").split(",").map(t => t.trim().toLowerCase()).filter(Boolean),
      fadeMs: Math.max(0, Math.round(Number(data.fadeMs ?? DEFAULT_FADE_MS) || 0)),
      items: (data.items ?? []).map(item => {
        if (item.type === "trackset") {
          return {
            id: item.id || `it_${foundry.utils.randomID(8)}`,
            type: "trackset",
            trackSetId: item.trackSetId || null,
            volume: Math.clamp(Number(item.volume ?? 0.7), 0, 1)
          };
        }
        return {
          id: item.id || `it_${foundry.utils.randomID(8)}`,
          type: item.type === "playlist" ? "playlist" : "sound",
          playlistId: item.playlistId,
          soundId: item.type === "sound" ? item.soundId : null,
          volume: Math.clamp(Number(item.volume ?? 0.8), 0, 1),
          repeat: item.type === "sound" ? Boolean(item.repeat ?? true) : null
        };
      })
    };

    const idx = list.findIndex(s => s.id === id);
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);

    await game.settings.set(MODULE_ID, SETTINGS.SOUNDSCAPES, list);
    return entry;
  }

  static async deleteSoundscape(id) {
    const list = this.getSoundscapes().filter(s => s.id !== id);
    await game.settings.set(MODULE_ID, SETTINGS.SOUNDSCAPES, list);

    // Clean up triggers pointing to this soundscape
    const triggers = this.getTriggers();
    let changed = false;
    for (const [sceneId, cfg] of Object.entries(triggers.scenes)) {
      const nextActivation = (cfg.activation ?? []).filter(scId => scId !== id);
      const nextCombatItems = (cfg.combat?.items ?? []).filter(item => item.id !== id);
      if (nextActivation.length !== (cfg.activation?.length ?? 0) || nextCombatItems.length !== (cfg.combat?.items?.length ?? 0)) {
        if (nextActivation.length === 0 && nextCombatItems.length === 0) {
          delete triggers.scenes[sceneId];
        } else {
          triggers.scenes[sceneId] = {
            activation: nextActivation,
            combat: { items: nextCombatItems }
          };
        }
        changed = true;
      }
    }
    if (triggers.combat.soundscapeId === id) {
      triggers.combat.soundscapeId = "";
      changed = true;
    }
    if (changed) await game.settings.set(MODULE_ID, SETTINGS.TRIGGERS, triggers);

    // Clean up runtime state (including any combat restore snapshot)
    const state = this.getRuntimeState();
    let stateChanged = false;
    if (state.primaryId === id) {
      state.primaryId = null;
      stateChanged = true;
    }
    if (state.layerIds.includes(id)) {
      state.layerIds = state.layerIds.filter(lid => lid !== id);
      stateChanged = true;
    }
    if (state.preCombatSnapshot) {
      if (state.preCombatSnapshot.primaryId === id) {
        state.preCombatSnapshot.primaryId = null;
        stateChanged = true;
      }
      if (state.preCombatSnapshot.layerIds?.includes(id)) {
        state.preCombatSnapshot.layerIds = state.preCombatSnapshot.layerIds.filter(lid => lid !== id);
        stateChanged = true;
      }
    }
    if (stateChanged) await this.setRuntimeState(state);
  }

  /* -------------------------------------------- */
  /*  Stingers (One-Shot SFX)                     */
  /* -------------------------------------------- */

  static getStingers() {
    const raw = game.settings.get(MODULE_ID, SETTINGS.STINGERS) ?? [];
    return foundry.utils.deepClone(raw).map(st => this.#normalizeStinger(st));
  }

  static getStinger(id) {
    return this.getStingers().find(s => s.id === id) ?? null;
  }

  static #normalizeStinger(st) {
    if (!Array.isArray(st.tracks) || st.tracks.length === 0) {
      if (st.playlistId && st.soundId) {
        st.tracks = [{
          id: `str_${foundry.utils.randomID(8)}`,
          playlistId: st.playlistId,
          soundId: st.soundId,
          delaySec: 0,
          volume: Math.clamp(Number(st.volume ?? 0.9), 0, 1)
        }];
      } else {
        st.tracks = [];
      }
    }
    return st;
  }

  static async saveStinger(data) {
    const list = this.getStingers();
    const id = data.id || `st_${foundry.utils.randomID(8)}`;

    let tracks = Array.isArray(data.tracks)
      ? data.tracks
          .filter(t => t?.playlistId && t?.soundId)
          .map(t => ({
            id: t.id || `str_${foundry.utils.randomID(8)}`,
            playlistId: t.playlistId,
            soundId: t.soundId,
            delaySec: Math.max(0, Number(t.delaySec ?? 0) || 0),
            volume: Math.clamp(Number(t.volume ?? 0.9), 0, 1)
          }))
      : [];

    // Backward compatibility if caller passes legacy single playlistId/soundId
    if (tracks.length === 0 && data.playlistId && data.soundId) {
      tracks = [{
        id: `str_${foundry.utils.randomID(8)}`,
        playlistId: data.playlistId,
        soundId: data.soundId,
        delaySec: 0,
        volume: Math.clamp(Number(data.volume ?? 0.9), 0, 1)
      }];
    }

    const entry = {
      id,
      name: (data.name || "Untitled Stinger").trim(),
      categoryId: data.categoryId || "",
      tags: Array.isArray(data.tags)
        ? data.tags.map(t => String(t).trim().toLowerCase()).filter(Boolean)
        : String(data.tags || "").split(",").map(t => t.trim().toLowerCase()).filter(Boolean),
      channel: ["interface", "environment", "music"].includes(data.channel) ? data.channel : "interface",
      icon: (data.icon || "fa-solid fa-bolt").trim(),
      color: data.color || "#f59e0b",
      tracks
    };

    const idx = list.findIndex(s => s.id === id);
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);

    await game.settings.set(MODULE_ID, SETTINGS.STINGERS, list);
    return entry;
  }

  static async deleteStinger(id) {
    const list = this.getStingers().filter(s => s.id !== id);
    await game.settings.set(MODULE_ID, SETTINGS.STINGERS, list);
  }

  /* -------------------------------------------- */
  /*  Triggers                                    */
  /* -------------------------------------------- */

  static #normalizeSceneTrigger(val) {
    if (!val) return { activation: [], combat: { items: [] } };
    // Legacy string or array -> activation-only trigger
    if (typeof val === "string" || Array.isArray(val)) {
      const ids = Array.isArray(val) ? val : [val];
      return {
        activation: [...new Set(ids.filter(Boolean))],
        combat: { items: [] }
      };
    }
    const activation = [...new Set((val.activation ?? []).filter(Boolean))];
    const validModes = new Set(["replacePrimary", "replaceAll", "layer"]);
    const seen = new Set();
    const items = [];

    if (Array.isArray(val.combat?.items)) {
      for (const item of val.combat.items) {
        if (!item?.id || seen.has(item.id)) continue;
        seen.add(item.id);
        items.push({
          id: item.id,
          mode: validModes.has(item.mode) ? item.mode : "replacePrimary"
        });
      }
    } else if (Array.isArray(val.combat?.soundscapeIds)) {
      // Migrate previous soundscapeIds + single mode format
      const legacyMode = val.combat.mode === "layer" ? "layer" : "replaceAll";
      for (const [idx, scId] of val.combat.soundscapeIds.entries()) {
        if (!scId || seen.has(scId)) continue;
        seen.add(scId);
        items.push({
          id: scId,
          mode: legacyMode === "layer" ? "layer" : (idx === 0 ? "replaceAll" : "layer")
        });
      }
    }

    return {
      activation,
      combat: { items }
    };
  }

  static getTriggers() {
    const raw = game.settings.get(MODULE_ID, SETTINGS.TRIGGERS) ?? {};
    const merged = foundry.utils.mergeObject(foundry.utils.deepClone(DEFAULT_TRIGGERS), raw, { inplace: false });
    const normalizedScenes = {};
    for (const [sceneId, val] of Object.entries(merged.scenes ?? {})) {
      const norm = this.#normalizeSceneTrigger(val);
      if (norm.activation.length > 0 || norm.combat.items.length > 0) {
        normalizedScenes[sceneId] = norm;
      }
    }
    merged.scenes = normalizedScenes;
    return merged;
  }

  static async setSceneTrigger(sceneId, config) {
    const triggers = this.getTriggers();
    const norm = this.#normalizeSceneTrigger(config);
    if (norm.activation.length > 0 || norm.combat.items.length > 0) {
      triggers.scenes[sceneId] = norm;
    } else {
      delete triggers.scenes[sceneId];
    }
    await game.settings.set(MODULE_ID, SETTINGS.TRIGGERS, triggers);
  }

  static async setCombatTrigger(partial) {
    const triggers = this.getTriggers();
    triggers.combat = foundry.utils.mergeObject(triggers.combat, partial, { inplace: false });
    await game.settings.set(MODULE_ID, SETTINGS.TRIGGERS, triggers);
  }

  /* -------------------------------------------- */
  /*  Runtime State                               */
  /* -------------------------------------------- */

  static getRuntimeState() {
    const raw = game.settings.get(MODULE_ID, SETTINGS.RUNTIME_STATE) ?? {};
    return foundry.utils.mergeObject(foundry.utils.deepClone(DEFAULT_RUNTIME_STATE), raw, { inplace: false });
  }

  static async setRuntimeState(state) {
    const merged = foundry.utils.mergeObject(foundry.utils.deepClone(DEFAULT_RUNTIME_STATE), state, { inplace: false });
    await game.settings.set(MODULE_ID, SETTINGS.RUNTIME_STATE, merged);
    return merged;
  }
}
