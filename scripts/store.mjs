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

  /**
   * Return sorted categories, optionally filtered to a tab scope ("soundscape" | "stinger").
   * Legacy categories without a `scope` property default to `"both"`.
   * @param {"soundscape"|"stinger"|null} [scope=null]
   */
  static getCategories(scope = null) {
    const raw = game.settings.get(MODULE_ID, SETTINGS.CATEGORIES) ?? DEFAULT_CATEGORIES;
    const list = foundry.utils.deepClone(raw)
      .map(c => ({ ...c, scope: c.scope || "both" }))
      .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
    if (!scope) return list;
    return list.filter(c => c.scope === scope || c.scope === "both");
  }

  static async saveCategory(category) {
    const list = this.getCategories();
    const id = category.id || `cat_${foundry.utils.randomID(8)}`;
    const validScope = category.scope === "soundscape" || category.scope === "stinger" || category.scope === "both"
      ? category.scope
      : "both";
    const entry = {
      id,
      name: (category.name || "Untitled").trim(),
      icon: (category.icon || "fa-solid fa-folder").trim(),
      color: category.color || "#6366f1",
      scope: validScope,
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

    // Clear categoryId from track sets, soundscapes, and stingers referencing it
    const trackSets = this.getTrackSets();
    let tsChanged = false;
    for (const ts of trackSets) {
      if (ts.categoryId === categoryId) {
        ts.categoryId = "";
        tsChanged = true;
      }
    }
    if (tsChanged) await game.settings.set(MODULE_ID, SETTINGS.TRACK_SETS, trackSets);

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

  /**
   * Restore any missing default categories without modifying or removing custom categories.
   * @returns {Promise<number>} Number of default categories restored
   */
  static async restoreDefaultCategories() {
    const list = this.getCategories();
    const existingIds = new Set(list.map(c => c.id));
    const existingKeys = new Set(list.map(c => `${c.name.toLowerCase()}::${c.scope}`));
    let restored = 0;

    for (const def of DEFAULT_CATEGORIES) {
      const key = `${def.name.toLowerCase()}::${def.scope}`;
      if (existingIds.has(def.id) || existingKeys.has(key)) continue;
      list.push(foundry.utils.deepClone(def));
      restored++;
    }

    if (restored > 0) {
      list.sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
      await game.settings.set(MODULE_ID, SETTINGS.CATEGORIES, list);
    }
    return restored;
  }

  static async reorderCategory(categoryId, direction) {
    const list = this.getCategories();
    const idx = list.findIndex(c => c.id === categoryId);
    if (idx < 0) return false;
    const swapIdx = direction === "up" ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= list.length) return false;
    const [moved] = list.splice(idx, 1);
    list.splice(swapIdx, 0, moved);
    list.forEach((cat, i) => { cat.sort = (i + 1) * 10; });
    await game.settings.set(MODULE_ID, SETTINGS.CATEGORIES, list);
    return true;
  }

  static async setSoundscapeCategory(soundscapeId, categoryId) {
    const list = this.getSoundscapes();
    const sc = list.find(s => s.id === soundscapeId);
    if (!sc) return null;
    const nextCat = categoryId || "";
    if ((sc.categoryId || "") === nextCat) return sc;
    sc.categoryId = nextCat;
    await game.settings.set(MODULE_ID, SETTINGS.SOUNDSCAPES, list);
    return sc;
  }

  static async addSoundscapeTag(soundscapeId, rawTag) {
    const clean = String(rawTag || "").trim().replace(/^#/, "").toLowerCase();
    if (!clean) return null;
    const list = this.getSoundscapes();
    const sc = list.find(s => s.id === soundscapeId);
    if (!sc) return null;
    sc.tags = Array.isArray(sc.tags) ? sc.tags : [];
    if (sc.tags.includes(clean)) return sc;
    sc.tags.push(clean);
    await game.settings.set(MODULE_ID, SETTINGS.SOUNDSCAPES, list);
    return sc;
  }

  static async removeSoundscapeTag(soundscapeId, rawTag) {
    const clean = String(rawTag || "").trim().replace(/^#/, "").toLowerCase();
    const list = this.getSoundscapes();
    const sc = list.find(s => s.id === soundscapeId);
    if (!sc || !Array.isArray(sc.tags)) return null;
    const next = sc.tags.filter(t => t !== clean);
    if (next.length === sc.tags.length) return sc;
    sc.tags = next;
    await game.settings.set(MODULE_ID, SETTINGS.SOUNDSCAPES, list);
    return sc;
  }

  /* -------------------------------------------- */
  /*  Track Sets (Reusable Virtual Playlists)     */
  /* -------------------------------------------- */

  static getTrackSets() {
    const raw = game.settings.get(MODULE_ID, SETTINGS.TRACK_SETS) ?? [];
    return foundry.utils.deepClone(raw).map(ts => ({
      ...ts,
      categoryId: ts.categoryId || "",
      tags: Array.isArray(ts.tags) ? ts.tags : [],
      mode: ts.mode === "sequential" ? "sequential" : "shuffle",
      defaultVolume: Math.clamp(Number(ts.defaultVolume ?? 0.7), 0, 1),
      fadeMs: Math.max(0, Math.round(Number(ts.fadeMs ?? DEFAULT_FADE_MS) || 0)),
      presetOnly: Boolean(ts.presetOnly),
      tracks: Array.isArray(ts.tracks) ? ts.tracks : []
    }));
  }

  static getTracklists() {
    return this.getTrackSets();
  }

  static getTrackSet(id) {
    return this.getTrackSets().find(ts => ts.id === id) ?? null;
  }

  /**
   * Return a sorted deduplicated list of all tags used across Track Sets, Soundscapes, and Stingers.
   * @returns {string[]}
   */
  static getAllTags() {
    const set = new Set();
    for (const ts of this.getTrackSets()) {
      for (const t of ts.tags ?? []) if (t) set.add(t);
    }
    for (const sc of this.getSoundscapes()) {
      for (const t of sc.tags ?? []) if (t) set.add(t);
    }
    for (const st of this.getStingers()) {
      for (const t of st.tags ?? []) if (t) set.add(t);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }

  static async saveTrackSet(data) {
    const list = this.getTrackSets();
    const id = data.id || `ts_${foundry.utils.randomID(8)}`;
    const entry = {
      id,
      name: (data.name || "Untitled Tracklist").trim(),
      categoryId: data.categoryId || "",
      tags: Array.isArray(data.tags)
        ? data.tags.map(t => String(t).trim().replace(/^#/, "").toLowerCase()).filter(Boolean)
        : String(data.tags || "").split(",").map(t => t.trim().replace(/^#/, "").toLowerCase()).filter(Boolean),
      mode: data.mode === "sequential" ? "sequential" : "shuffle",
      defaultVolume: Math.clamp(Number(data.defaultVolume ?? 0.7), 0, 1),
      fadeMs: Math.max(0, Math.round(Number(data.fadeMs ?? DEFAULT_FADE_MS) || 0)),
      presetOnly: Boolean(data.presetOnly),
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

  static async setTrackSetCategory(trackSetId, categoryId) {
    const list = this.getTrackSets();
    const ts = list.find(t => t.id === trackSetId);
    if (!ts) return null;
    const nextCat = categoryId || "";
    if ((ts.categoryId || "") === nextCat) return ts;
    ts.categoryId = nextCat;
    await game.settings.set(MODULE_ID, SETTINGS.TRACK_SETS, list);
    return ts;
  }

  static async addTrackSetTag(trackSetId, rawTag) {
    const clean = String(rawTag || "").trim().replace(/^#/, "").toLowerCase();
    if (!clean) return null;
    const list = this.getTrackSets();
    const ts = list.find(t => t.id === trackSetId);
    if (!ts) return null;
    ts.tags = Array.isArray(ts.tags) ? ts.tags : [];
    if (ts.tags.includes(clean)) return ts;
    ts.tags.push(clean);
    await game.settings.set(MODULE_ID, SETTINGS.TRACK_SETS, list);
    return ts;
  }

  static async removeTrackSetTag(trackSetId, rawTag) {
    const clean = String(rawTag || "").trim().replace(/^#/, "").toLowerCase();
    const list = this.getTrackSets();
    const ts = list.find(t => t.id === trackSetId);
    if (!ts || !Array.isArray(ts.tags)) return null;
    const next = ts.tags.filter(t => t !== clean);
    if (next.length === ts.tags.length) return ts;
    ts.tags = next;
    await game.settings.set(MODULE_ID, SETTINGS.TRACK_SETS, list);
    return ts;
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

    // Clean up any automation triggers pointing to this Track Set
    const triggers = this.getTriggers();
    let triggersChanged = false;
    for (const [sceneId, cfg] of Object.entries(triggers.scenes ?? {})) {
      const nextAct = (cfg.activation ?? []).filter(tid => tid !== id);
      const nextCombat = (cfg.combat?.items ?? []).filter(item => item.id !== id);
      if (nextAct.length !== (cfg.activation?.length ?? 0) || nextCombat.length !== (cfg.combat?.items?.length ?? 0)) {
        if (nextAct.length === 0 && nextCombat.length === 0) delete triggers.scenes[sceneId];
        else triggers.scenes[sceneId] = { activation: nextAct, combat: { items: nextCombat } };
        triggersChanged = true;
      }
    }
    if (triggers.combat?.soundscapeId === id) {
      triggers.combat.soundscapeId = "";
      triggersChanged = true;
    }
    if (Array.isArray(triggers.combat?.items)) {
      const nextGlobalCombat = triggers.combat.items.filter(item => item.id !== id);
      if (nextGlobalCombat.length !== triggers.combat.items.length) {
        triggers.combat.items = nextGlobalCombat;
        triggersChanged = true;
      }
    }
    if (triggersChanged) await game.settings.set(MODULE_ID, SETTINGS.TRIGGERS, triggers);

    // Clean up any runtime tracking state for this Track Set
    const state = this.getRuntimeState();
    let stateChanged = false;
    if (state.trackSetState && id in state.trackSetState) {
      delete state.trackSetState[id];
      stateChanged = true;
    }
    if (state.activeTrackSetIds?.includes(id)) {
      state.activeTrackSetIds = state.activeTrackSetIds.filter(tsId => tsId !== id);
      stateChanged = true;
    }
    if (state.activeTrackSetVolumes && id in state.activeTrackSetVolumes) {
      delete state.activeTrackSetVolumes[id];
      stateChanged = true;
    }
    if (stateChanged) await this.setRuntimeState(state);
    await this.pruneOrphanPresetTrackSets();
  }

  /**
   * One-time backwards-compatible migration:
   * - Converts any legacy Soundscape items of type "sound" or "playlist" into reusable Track Sets
   *   (inheriting the Soundscape's categoryId & tags) so every Soundscape is a clean preset of Track Sets.
   * - Also clears categoryId on deleted categories safely.
   */
  static async migrateIfNeeded() {
    if (!game.user?.isActiveGM) return;
    const soundscapes = this.getSoundscapes();
    const trackSets = this.getTrackSets();
    let scChanged = false;
    let tsChanged = false;

    const findOrCreateTrackSet = ({ name, categoryId, tags, defaultVolume, fadeMs, tracks }) => {
      const sig = tracks.map(t => `${t.playlistId}:${t.soundId}`).sort().join("|");
      const existing = trackSets.find(ts =>
        ts.tracks.map(t => `${t.playlistId}:${t.soundId}`).sort().join("|") === sig
      );
      if (existing) {
        if (!existing.categoryId && categoryId) {
          existing.categoryId = categoryId;
          tsChanged = true;
        }
        return existing;
      }
      const created = {
        id: `ts_${foundry.utils.randomID(8)}`,
        name: name || "Untitled Track Set",
        categoryId: categoryId || "",
        tags: [...(tags ?? [])],
        mode: "shuffle",
        defaultVolume: Math.clamp(Number(defaultVolume ?? 0.7), 0, 1),
        fadeMs: Math.max(0, Math.round(Number(fadeMs ?? DEFAULT_FADE_MS) || 0)),
        tracks
      };
      trackSets.push(created);
      tsChanged = true;
      return created;
    };

    for (const sc of soundscapes) {
      if (!Array.isArray(sc.items)) continue;
      const nextItems = [];
      for (const item of sc.items) {
        if (item.type === "trackset" && item.trackSetId) {
          nextItems.push({
            id: item.id || `it_${foundry.utils.randomID(8)}`,
            type: "trackset",
            trackSetId: item.trackSetId,
            volume: Math.clamp(Number(item.volume ?? 0.7), 0, 1)
          });
          continue;
        }
        if (item.type === "sound" && item.playlistId && item.soundId) {
          const pl = game.playlists.get(item.playlistId);
          const snd = pl?.sounds.get(item.soundId);
          const ts = findOrCreateTrackSet({
            name: snd?.name || sc.name || "Track",
            categoryId: sc.categoryId || "",
            tags: sc.tags ?? [],
            defaultVolume: item.volume ?? 0.7,
            fadeMs: sc.fadeMs ?? DEFAULT_FADE_MS,
            tracks: [{ playlistId: item.playlistId, soundId: item.soundId }]
          });
          nextItems.push({
            id: item.id || `it_${foundry.utils.randomID(8)}`,
            type: "trackset",
            trackSetId: ts.id,
            volume: Math.clamp(Number(item.volume ?? 0.7), 0, 1)
          });
          scChanged = true;
        } else if (item.type === "playlist" && item.playlistId) {
          const pl = game.playlists.get(item.playlistId);
          const plTracks = pl ? pl.sounds.contents.map(s => ({ playlistId: pl.id, soundId: s.id })) : [];
          if (plTracks.length > 0) {
            const ts = findOrCreateTrackSet({
              name: pl.name || sc.name || "Playlist",
              categoryId: sc.categoryId || "",
              tags: sc.tags ?? [],
              defaultVolume: item.volume ?? 0.7,
              fadeMs: sc.fadeMs ?? DEFAULT_FADE_MS,
              tracks: plTracks
            });
            nextItems.push({
              id: item.id || `it_${foundry.utils.randomID(8)}`,
              type: "trackset",
              trackSetId: ts.id,
              volume: Math.clamp(Number(item.volume ?? 0.7), 0, 1)
            });
            scChanged = true;
          }
        }
      }
      if (scChanged) sc.items = nextItems;
    }

    if (tsChanged) await game.settings.set(MODULE_ID, SETTINGS.TRACK_SETS, trackSets);
    if (scChanged) await game.settings.set(MODULE_ID, SETTINGS.SOUNDSCAPES, soundscapes);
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

  /**
   * Compute inherited tags, category metadata, Track Set names, and missing-ref status
   * for a Soundscape preset from its component Track Sets.
   */
  static getSoundscapeDerivedMeta(soundscape, { trackSetMap = null, catMap = null } = {}) {
    const tsMap = trackSetMap ?? new Map(this.getTrackSets().map(ts => [ts.id, ts]));
    const cMap = catMap ?? new Map(this.getCategories().map(c => [c.id, c]));
    const ownTags = Array.isArray(soundscape?.tags) ? soundscape.tags : [];
    const ownTagSet = new Set(ownTags);
    const inheritedTagSet = new Set();
    const categoryIdSet = new Set();
    const categories = [];
    const trackSetNames = [];
    let hasMissing = false;

    for (const item of soundscape?.items ?? []) {
      const ts = item.trackSetId ? tsMap.get(item.trackSetId) : null;
      if (!ts) {
        hasMissing = true;
        continue;
      }
      trackSetNames.push(ts.name);
      if ((ts.tracks ?? []).length === 0 || (ts.tracks ?? []).some(t => !game.playlists.get(t.playlistId)?.sounds.get(t.soundId))) {
        hasMissing = true;
      }
      for (const tag of ts.tags ?? []) {
        if (!ownTagSet.has(tag)) inheritedTagSet.add(tag);
      }
      if (ts.categoryId && !categoryIdSet.has(ts.categoryId)) {
        categoryIdSet.add(ts.categoryId);
        const cat = cMap.get(ts.categoryId);
        if (cat) categories.push(cat);
      }
    }

    const inheritedTags = Array.from(inheritedTagSet).sort();
    const allTags = [...ownTags, ...inheritedTags];
    return {
      ownTags,
      inheritedTags,
      allTags,
      categoryIds: Array.from(categoryIdSet),
      categories,
      trackSetNames,
      hasMissing
    };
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
    await this.pruneOrphanPresetTrackSets();
    return entry;
  }

  /**
   * Delete any `presetOnly` (one-off Soundscape) Track Sets that are no longer
   * referenced by any Soundscape, automation trigger, or active mix.
   */
  static async pruneOrphanPresetTrackSets() {
    const allSets = this.getTrackSets();
    const presetSets = allSets.filter(ts => ts.presetOnly);
    if (presetSets.length === 0) return 0;

    const referenced = new Set();
    for (const sc of this.getSoundscapes()) {
      for (const item of sc.items ?? []) {
        if (item.type === "trackset" && item.trackSetId) referenced.add(item.trackSetId);
      }
    }
    const triggers = this.getTriggers();
    for (const item of triggers.combat?.items ?? []) {
      if (item?.id) referenced.add(item.id);
    }
    for (const cfg of Object.values(triggers.scenes ?? {})) {
      for (const id of cfg?.activation ?? []) if (id) referenced.add(id);
      for (const item of cfg?.combat?.items ?? []) if (item?.id) referenced.add(item.id);
    }
    const state = this.getRuntimeState();
    for (const id of state.activeTrackSetIds ?? []) if (id) referenced.add(id);
    for (const id of state.preCombatSnapshot?.activeTrackSetIds ?? []) if (id) referenced.add(id);

    const remaining = allSets.filter(ts => !ts.presetOnly || referenced.has(ts.id));
    const removedCount = allSets.length - remaining.length;
    if (removedCount > 0) {
      await game.settings.set(MODULE_ID, SETTINGS.TRACK_SETS, remaining);
    }
    return removedCount;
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
    if (Array.isArray(triggers.combat.items)) {
      const nextGlobalCombat = triggers.combat.items.filter(item => item.id !== id);
      if (nextGlobalCombat.length !== triggers.combat.items.length) {
        triggers.combat.items = nextGlobalCombat;
        changed = true;
      }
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
    await this.pruneOrphanPresetTrackSets();
  }

  /* -------------------------------------------- */
  /*  Stingers (One-Shot SFX)                     */
  /* -------------------------------------------- */

  static getStingers() {
    const raw = game.settings.get(MODULE_ID, SETTINGS.STINGERS) ?? [];
    return foundry.utils.deepClone(raw).map(st => this.#normalizeStinger(st));
  }

  static getSfx() {
    return this.getStingers();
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
      name: (data.name || "Untitled Sound Effect").trim(),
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

  static async setStingerCategory(stingerId, categoryId) {
    const list = this.getStingers();
    const st = list.find(s => s.id === stingerId);
    if (!st) return null;
    const nextCat = categoryId || "";
    if ((st.categoryId || "") === nextCat) return st;
    st.categoryId = nextCat;
    await game.settings.set(MODULE_ID, SETTINGS.STINGERS, list);
    return st;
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

    const validModes = new Set(["replacePrimary", "replaceAll", "layer"]);
    const hasExplicitItems = Array.isArray(raw?.combat?.items);
    const seenCombat = new Set();
    const combatItems = [];
    if (hasExplicitItems) {
      for (const item of raw.combat.items) {
        if (!item?.id || seenCombat.has(item.id)) continue;
        seenCombat.add(item.id);
        combatItems.push({
          id: item.id,
          mode: validModes.has(item.mode) ? item.mode : "replacePrimary"
        });
      }
    } else if (merged.combat?.soundscapeId) {
      const legacyMode = merged.combat.mode === "layer"
        ? "layer"
        : merged.combat.mode === "replaceAll"
          ? "replaceAll"
          : "replacePrimary";
      combatItems.push({ id: merged.combat.soundscapeId, mode: legacyMode });
    }
    merged.combat.items = combatItems;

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
    const next = foundry.utils.mergeObject(triggers.combat, partial, { inplace: false });
    if (Array.isArray(partial?.items)) {
      next.items = foundry.utils.deepClone(partial.items);
      next.soundscapeId = "";
    }
    triggers.combat = next;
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
