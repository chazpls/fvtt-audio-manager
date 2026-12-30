import { DEFAULT_FADE_MS } from "./constants.mjs";
import { AudioEngine } from "./engine.mjs";
import { AudioManagerStore } from "./store.mjs";

/**
 * Automates soundscape transitions on Scene activation and Combat start/end.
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
    const soundscapeIds = (sceneConfig?.activation ?? [])
      .filter(id => id && AudioManagerStore.getSoundscape(id));
    if (soundscapeIds.length === 0) return;

    const [primaryId, ...layerIds] = soundscapeIds;
    const state = AudioManagerStore.getRuntimeState();

    // If a combat override is currently active, update the pre-combat snapshot
    // so the new scene's soundscapes start automatically once combat ends.
    if (state.preCombatSnapshot) {
      state.preCombatSnapshot.primaryId = primaryId;
      state.preCombatSnapshot.layerIds = layerIds;
      await AudioManagerStore.setRuntimeState(state);
      return;
    }

    const primary = AudioManagerStore.getSoundscape(primaryId);
    await AudioEngine.applyState(primaryId, layerIds, {
      fadeMs: primary?.fadeMs ?? DEFAULT_FADE_MS
    });
  }

  static async #onCombatStart(combat) {
    // combatStart only fires on the GM client that started the encounter
    if (!game.user.isGM) return;

    const triggers = AudioManagerStore.getTriggers();
    const sceneId = combat.scene?.id ?? game.scenes.active?.id;
    const sceneCombatItems = (sceneId ? triggers.scenes?.[sceneId]?.combat?.items : null) ?? [];
    const validSceneItems = sceneCombatItems.filter(i => i?.id && AudioManagerStore.getSoundscape(i.id));

    /** @type {Array<{ id: string, mode: "replacePrimary"|"replaceAll"|"layer" }>} */
    let combatItems = [];
    const restoreOnEnd = triggers.combat?.restoreOnEnd ?? true;

    if (validSceneItems.length > 0) {
      // Per-scene combat configuration takes priority
      combatItems = validSceneItems;
    } else if (triggers.combat?.enabled && triggers.combat.soundscapeId && AudioManagerStore.getSoundscape(triggers.combat.soundscapeId)) {
      // Fall back to default global combat trigger
      combatItems = [{
        id: triggers.combat.soundscapeId,
        mode: triggers.combat.mode === "layer" ? "layer" : "replaceAll"
      }];
    } else {
      return;
    }

    const state = AudioManagerStore.getRuntimeState();
    const shouldSnapshot = Boolean(restoreOnEnd);
    const snapshot = shouldSnapshot
      ? (state.preCombatSnapshot ?? {
          primaryId: state.primaryId,
          layerIds: [...state.layerIds]
        })
      : null;

    let nextPrimary = state.primaryId;
    let nextLayers = [...state.layerIds];

    if (combatItems.some(i => i.mode === "replaceAll")) {
      nextPrimary = null;
      nextLayers = [];
    }

    let primarySetByCombat = false;
    for (const item of combatItems) {
      if (item.mode === "replaceAll" || item.mode === "replacePrimary") {
        if (!primarySetByCombat) {
          nextPrimary = item.id;
          nextLayers = nextLayers.filter(id => id !== item.id);
          primarySetByCombat = true;
        } else if (item.id !== nextPrimary && !nextLayers.includes(item.id)) {
          nextLayers.push(item.id);
        }
      } else {
        // "layer"
        if (item.id !== nextPrimary && !nextLayers.includes(item.id)) {
          nextLayers.push(item.id);
        }
      }
    }

    const firstCombatSc = AudioManagerStore.getSoundscape(combatItems[0].id);
    const fadeMs = firstCombatSc?.fadeMs ?? DEFAULT_FADE_MS;

    await AudioEngine.applyState(nextPrimary, nextLayers, {
      fadeMs,
      preCombatSnapshot: snapshot
    });
  }

  static async #onDeleteCombat(combat) {
    if (!game.user.isActiveGM) return;

    // Wait until no other started combat remains active
    const remainingStartedCombat = game.combats.some(c => c.id !== combat.id && c.started);
    if (remainingStartedCombat) return;

    const state = AudioManagerStore.getRuntimeState();
    const snapshot = state.preCombatSnapshot;
    if (!snapshot) return;

    const triggers = AudioManagerStore.getTriggers();
    if (!triggers.combat?.restoreOnEnd) {
      // Always clear any leftover snapshot so future Scene triggers aren't blocked
      await AudioManagerStore.setRuntimeState({ ...state, preCombatSnapshot: null });
      return;
    }

    await AudioEngine.applyState(snapshot.primaryId, snapshot.layerIds ?? [], {
      preCombatSnapshot: null
    });
  }
}
