import { DEFAULT_FADE_MS } from "./constants.mjs";
import { AudioEngine } from "./engine.mjs";
import { AudioManagerStore } from "./store.mjs";

/**
 * Resolve an automation trigger ID (a Track Set ID, or a legacy Soundscape ID)
 * into an array of `{ trackSetId, volume, categoryId, fadeMs }`.
 */
function resolveTriggerTarget(id) {
  if (!id) return [];
  const ts = AudioManagerStore.getTrackSet(id);
  if (ts) {
    return [{
      trackSetId: ts.id,
      volume: ts.defaultVolume ?? 0.7,
      categoryId: ts.categoryId || "",
      fadeMs: ts.fadeMs ?? DEFAULT_FADE_MS
    }];
  }
  const sc = AudioManagerStore.getSoundscape(id);
  if (sc) {
    return (sc.items ?? [])
      .filter(i => i.type === "trackset" && i.trackSetId)
      .map(i => {
        const inner = AudioManagerStore.getTrackSet(i.trackSetId);
        if (!inner) return null;
        return {
          trackSetId: inner.id,
          volume: i.volume ?? inner.defaultVolume ?? 0.7,
          categoryId: inner.categoryId || "",
          fadeMs: sc.fadeMs ?? inner.fadeMs ?? DEFAULT_FADE_MS
        };
      })
      .filter(Boolean);
  }
  return [];
}

/**
 * Automates audio transitions on Scene activation and Combat start/end.
 * All handlers execute strictly on the single active GM client.
 */
export class TriggerManager {
  static registerHooks() {
    Hooks.on("updateScene", this.#onUpdateScene.bind(this));
    Hooks.on("combatStart", this.#onCombatStart.bind(this));
    Hooks.on("deleteCombat", this.#onDeleteCombat.bind(this));
  }

  static async #onUpdateScene(scene, changed) {
    if (!game.user.isActiveGM) return;
    if (changed.active !== true) return;

    const triggers = AudioManagerStore.getTriggers();
    const sceneConfig = triggers.scenes?.[scene.id];
    const resolved = [];
    for (const id of sceneConfig?.activation ?? []) {
      resolved.push(...resolveTriggerTarget(id));
    }
    if (resolved.length === 0) return;

    const nextIds = [];
    const nextVolumes = {};
    for (const r of resolved) {
      if (!nextIds.includes(r.trackSetId)) nextIds.push(r.trackSetId);
      nextVolumes[r.trackSetId] = r.volume;
    }

    const state = AudioManagerStore.getRuntimeState();

    // If a combat override is currently active, update the pre-combat snapshot
    // so the new scene's Track Sets start automatically once combat ends.
    if (state.preCombatSnapshot) {
      state.preCombatSnapshot.activeTrackSetIds = nextIds;
      state.preCombatSnapshot.activeTrackSetVolumes = nextVolumes;
      state.preCombatSnapshot.activeSoundscapeId = null;
      await AudioManagerStore.setRuntimeState(state);
      return;
    }

    await AudioEngine.applyMix(nextIds, {
      volumes: nextVolumes,
      fadeMs: resolved[0]?.fadeMs ?? DEFAULT_FADE_MS,
      activeSoundscapeId: null
    });
  }

  static async #onCombatStart(combat) {
    // combatStart only fires on the GM client that started the encounter
    if (!game.user.isGM) return;

    const triggers = AudioManagerStore.getTriggers();
    if (!triggers.combat?.enabled) return;

    const sceneId = combat.scene?.id ?? game.scenes.active?.id;
    const sceneCombatItems = (sceneId ? triggers.scenes?.[sceneId]?.combat?.items : null) ?? [];
    const validSceneItems = sceneCombatItems.filter(i => i?.id && resolveTriggerTarget(i.id).length > 0);

    /** @type {Array<{ id: string, mode: "replacePrimary"|"replaceAll"|"layer" }>} */
    let combatItems = [];
    const restoreOnEnd = triggers.combat?.restoreOnEnd ?? true;

    if (validSceneItems.length > 0) {
      combatItems = validSceneItems;
    } else {
      const validGlobalItems = (triggers.combat.items ?? [])
        .filter(i => i?.id && resolveTriggerTarget(i.id).length > 0);
      if (validGlobalItems.length > 0) {
        combatItems = validGlobalItems;
      } else {
        return;
      }
    }

    const state = AudioManagerStore.getRuntimeState();
    const shouldSnapshot = Boolean(restoreOnEnd);
    const snapshot = shouldSnapshot
      ? (state.preCombatSnapshot ?? {
          activeTrackSetIds: [...(state.activeTrackSetIds ?? [])],
          activeTrackSetVolumes: foundry.utils.deepClone(state.activeTrackSetVolumes ?? {}),
          activeSoundscapeId: state.activeSoundscapeId ?? null,
          primaryId: state.primaryId,
          layerIds: [...(state.layerIds ?? [])]
        })
      : null;

    let nextIds = [...(state.activeTrackSetIds ?? [])];
    const nextVolumes = { ...(state.activeTrackSetVolumes ?? {}) };

    if (combatItems.some(i => i.mode === "replaceAll")) {
      nextIds = [];
      for (const k of Object.keys(nextVolumes)) delete nextVolumes[k];
    }

    let fadeMs = DEFAULT_FADE_MS;
    for (const item of combatItems) {
      const targets = resolveTriggerTarget(item.id);
      if (targets.length === 0) continue;
      fadeMs = targets[0].fadeMs ?? fadeMs;

      if (item.mode === "replacePrimary") {
        // Replace active Track Sets in the same category, keeping other audio lanes running
        const replaceCats = new Set(targets.map(t => t.categoryId).filter(Boolean));
        if (replaceCats.size > 0) {
          nextIds = nextIds.filter(existingId => {
            const existing = AudioManagerStore.getTrackSet(existingId);
            if (existing && replaceCats.has(existing.categoryId)) {
              delete nextVolumes[existingId];
              return false;
            }
            return true;
          });
        }
      }

      for (const t of targets) {
        if (!nextIds.includes(t.trackSetId)) nextIds.push(t.trackSetId);
        nextVolumes[t.trackSetId] = t.volume;
      }
    }

    await AudioEngine.applyMix(nextIds, {
      volumes: nextVolumes,
      fadeMs,
      activeSoundscapeId: null,
      preCombatSnapshot: snapshot
    });
  }

  static async #onDeleteCombat(combat) {
    if (!game.user.isActiveGM) return;

    const remainingStartedCombat = game.combats.some(c => c.id !== combat.id && c.started);
    if (remainingStartedCombat) return;

    const state = AudioManagerStore.getRuntimeState();
    const snapshot = state.preCombatSnapshot;
    if (!snapshot) return;

    const triggers = AudioManagerStore.getTriggers();
    if (!triggers.combat?.restoreOnEnd) {
      await AudioManagerStore.setRuntimeState({ ...state, preCombatSnapshot: null });
      return;
    }

    if (Array.isArray(snapshot.activeTrackSetIds)) {
      await AudioEngine.applyMix(snapshot.activeTrackSetIds, {
        volumes: snapshot.activeTrackSetVolumes ?? {},
        fadeMs: DEFAULT_FADE_MS,
        activeSoundscapeId: snapshot.activeSoundscapeId ?? null,
        primaryId: snapshot.primaryId ?? null,
        layerIds: snapshot.layerIds ?? [],
        preCombatSnapshot: null
      });
      return;
    }

    await AudioEngine.applyState(snapshot.primaryId, snapshot.layerIds ?? [], {
      preCombatSnapshot: null
    });
  }
}
