import { DEFAULT_FADE_MS, HOOKS, SOCKET_EVENTS, SOCKET_NAME } from "./constants.mjs";
import { AudioManagerStore } from "./store.mjs";
import { volumeToPercent, volumeToSlider } from "./utils.mjs";

/**
 * Core audio playback engine built on Foundry v14's native Playlist,
 * PlaylistSound, and Web Audio Sound APIs for automatic multi-client sync.
 */
export class AudioEngine {
  /** Client-local memory of pre-mute volumes keyed by `${playlistId}:${soundId}` */
  static #preMuteVolumes = new Map();
  /** @type {Map<string, { id: string, stingerId: string|null, stingerName: string, soundName: string, playlistName: string, volume: number, preMuteVolume: number, channel: string, broadcast: boolean, pending: boolean, delaySec: number, timerId: number|null, sound: Sound|null }>} */
  static #activeStingers = new Map();
  /** @type {{ primaryId: string|null, layerIds: string[], preCombatSnapshot: object|null }|null} */
  static #lastStoppedMix = null;
  static #reconciling = false;
  /** @type {Map<string, Sound>} Remote client stinger sounds keyed by entryId */
  static #remoteStingerSounds = new Map();
  /** @type {Set<string>} Remote entryIds cancelled while still loading */
  static #cancelledRemoteStingers = new Set();
  /** @type {Map<string, Function>} Per-entry debounced socket volume emitters */
  static #stingerVolumeEmitters = new Map();
  static #interceptorRegistered = false;
  static #socketRegistered = false;

  /** Local-only single-track audition state for Audio Library browsers */
  static #libraryPreviewKey = null;
  static #libraryPreviewSound = null;
  static #libraryPreviewToken = 0;

  /** Local-only soundscape preview state (never broadcast to players) */
  static #previewActive = false;
  static #previewOwnerId = null;
  static #previewToken = 0;
  /** @type {Map<string, Sound[]>} keyed by soundscape item.id */
  static #previewSounds = new Map();
  /** @type {Set<PlaylistSound>} live sounds ducked locally during preview */
  static #duckedLiveSounds = new Set();

  /* -------------------------------------------- */
  /*  Module Socket (Multi-Client Stinger Sync)   */
  /* -------------------------------------------- */

  static registerSocket() {
    if (this.#socketRegistered) return;
    this.#socketRegistered = true;
    game.socket.on(SOCKET_NAME, msg => this.#onSocketMessage(msg));
  }

  static #emitSocket(type, payload = {}) {
    game.socket.emit(SOCKET_NAME, { type, ...payload });
  }

  static #onSocketMessage(msg) {
    if (!msg?.type) return;

    switch (msg.type) {
      case SOCKET_EVENTS.STINGER_PLAY: {
        const { entryId, src, volume, channel } = msg;
        if (!entryId || !src) return;
        this.#cancelledRemoteStingers.delete(entryId);
        const context = game.audio[channel] ?? game.audio.interface;
        game.audio.play(src, {
          volume: Math.clamp(Number(volume ?? 0.9), 0, 1),
          loop: false,
          context
        }).then(soundObj => {
          if (!soundObj || soundObj.failed) return;
          if (this.#cancelledRemoteStingers.delete(entryId)) {
            soundObj.stop({ fade: 150, volume: 0 });
            return;
          }
          this.#remoteStingerSounds.set(entryId, soundObj);
          const cleanup = () => this.#remoteStingerSounds.delete(entryId);
          soundObj.addEventListener("end", cleanup, { once: true });
          soundObj.addEventListener("stop", cleanup, { once: true });
        }).catch(() => {});
        break;
      }

      case SOCKET_EVENTS.STINGER_VOLUME: {
        const soundObj = this.#remoteStingerSounds.get(msg.entryId);
        if (soundObj?.playing) {
          soundObj.fade(Math.clamp(Number(msg.volume ?? 0), 0, 1), { duration: 80 });
        }
        break;
      }

      case SOCKET_EVENTS.STINGER_STOP: {
        const { entryId, fadeMs = 150 } = msg;
        const soundObj = this.#remoteStingerSounds.get(entryId);
        if (soundObj) {
          this.#remoteStingerSounds.delete(entryId);
          if (soundObj.playing) soundObj.stop({ fade: fadeMs, volume: 0 });
        } else if (entryId) {
          this.#cancelledRemoteStingers.add(entryId);
        }
        break;
      }

      case SOCKET_EVENTS.STINGER_STOP_ALL: {
        const fadeMs = Math.min(Math.max(0, Math.round(Number(msg.fadeMs ?? 300) || 0)), 300);
        for (const soundObj of this.#remoteStingerSounds.values()) {
          if (soundObj.playing) soundObj.stop({ fade: fadeMs, volume: 0 });
        }
        this.#remoteStingerSounds.clear();
        break;
      }
    }
  }

  /* -------------------------------------------- */
  /*  Track Set End-of-Track Interceptor          */
  /* -------------------------------------------- */

  /**
   * Wrap Playlist.prototype._onSoundEnd once so that when a track owned by an
   * active Track Set finishes naturally, we advance the Track Set instead of
   * letting Foundry's parent Playlist advance to an unrelated track.
   */
  static registerTrackSetInterceptor() {
    if (this.#interceptorRegistered) return;
    this.#interceptorRegistered = true;

    const PlaylistClass = foundry.documents?.Playlist ?? globalThis.Playlist;
    if (!PlaylistClass?.prototype?._onSoundEnd) return;

    const originalOnSoundEnd = PlaylistClass.prototype._onSoundEnd;
    PlaylistClass.prototype._onSoundEnd = async function (sound) {
      if (AudioEngine.findActiveTrackSetForSound(this.id, sound.id)) {
        if (game.user.isActiveGM) return AudioEngine.advanceTrackSetForSound(this.id, sound.id);
        return;
      }
      return originalOnSoundEnd.call(this, sound);
    };
  }

  /**
   * Resolve a soundscape's trackset item to its reusable Track Set definition
   * (falling back to inline tracks for backward compatibility).
   * @param {object} item
   */
  static #resolveTrackSet(item) {
    if (item.trackSetId) return AudioManagerStore.getTrackSet(item.trackSetId);
    if (item.pendingTrackSet) return item.pendingTrackSet;
    return item.tracks ? item : null;
  }

  /**
   * Find the active Track Set currently managing a given (playlistId, soundId).
   * @param {string} playlistId
   * @param {string} soundId
   * @returns {{ trackSet: object, stateKey: string, stateEntry: object }|null}
   */
  static findActiveTrackSetForSound(playlistId, soundId) {
    const state = AudioManagerStore.getRuntimeState();
    const trackSetState = state.trackSetState ?? {};
    const activeIds = state.activeTrackSetIds ?? [];

    for (const tsId of activeIds) {
      const trackSet = AudioManagerStore.getTrackSet(tsId);
      if (!trackSet) continue;
      const entry = trackSetState[tsId];
      if (entry && entry.playlistId === playlistId && entry.soundId === soundId) {
        return { trackSet, stateKey: tsId, stateEntry: entry };
      }
    }
    return null;
  }

  /**
   * Advance the Track Set currently playing (playlistId, soundId) to its next track.
   * @param {string} playlistId
   * @param {string} soundId
   */
  static async advanceTrackSetForSound(playlistId, soundId) {
    if (!game.user.isGM) return;
    const match = this.findActiveTrackSetForSound(playlistId, soundId);
    if (!match) return;

    const { trackSet, stateKey } = match;
    const validTracks = (trackSet.tracks ?? []).filter(t => game.playlists.get(t.playlistId)?.sounds.get(t.soundId));
    if (validTracks.length === 0) return;

    const currentIdx = validTracks.findIndex(t => t.playlistId === playlistId && t.soundId === soundId);
    let nextIdx = 0;

    if (validTracks.length === 1) {
      nextIdx = 0;
    } else if (trackSet.mode === "shuffle") {
      // Pick a random track other than the one that just ended
      const candidates = validTracks
        .map((_, idx) => idx)
        .filter(idx => idx !== currentIdx);
      nextIdx = candidates[Math.floor(Math.random() * candidates.length)];
    } else {
      nextIdx = currentIdx >= 0 ? (currentIdx + 1) % validTracks.length : 0;
    }

    const nextTrack = validTracks[nextIdx];
    const state = AudioManagerStore.getRuntimeState();
    const nextVolumes = { ...(state.activeTrackSetVolumes ?? {}) };
    const endingSound = game.playlists.get(playlistId)?.sounds.get(soundId);
    if (endingSound && typeof endingSound.volume === "number") {
      nextVolumes[stateKey] = Math.clamp(Number(endingSound.volume), 0, 1);
    }
    const nextTrackSetState = {
      ...(state.trackSetState ?? {}),
      [stateKey]: {
        playlistId: nextTrack.playlistId,
        soundId: nextTrack.soundId,
        index: nextIdx
      }
    };

    await this.applyMix(state.activeTrackSetIds ?? [], {
      volumes: nextVolumes,
      fadeMs: trackSet.fadeMs ?? DEFAULT_FADE_MS,
      activeSoundscapeId: state.activeSoundscapeId ?? null,
      primaryId: state.primaryId ?? null,
      layerIds: state.layerIds ?? [],
      preCombatSnapshot: state.preCombatSnapshot,
      trackSetStateOverride: nextTrackSetState
    });
  }

  /* -------------------------------------------- */
  /*  Track Set Transitions (Live Mixing Board)   */
  /* -------------------------------------------- */

  /**
   * Play or layer an individual Track Set directly from the Mixing Board.
   * - Default: replaces any currently playing Track Set in the same category, keeping other categories running.
   * - `keepCategory: true`: toggles this Track Set independently (allows stacking in the same category).
   * - `replaceAll: true`: replaces the entire active mix with just this Track Set.
   */
  static async playTrackSet(trackSetId, { replaceAll = false, keepCategory = false } = {}) {
    if (!game.user.isGM) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.GMOnly"));
      return;
    }

    const ts = AudioManagerStore.getTrackSet(trackSetId);
    if (!ts) return;

    const state = AudioManagerStore.getRuntimeState();
    const currentIds = [...(state.activeTrackSetIds ?? [])];
    const nextVolumes = { ...(state.activeTrackSetVolumes ?? {}) };

    if (replaceAll) {
      await this.applyMix([trackSetId], {
        volumes: { [trackSetId]: ts.defaultVolume ?? 0.7 },
        fadeMs: ts.fadeMs ?? DEFAULT_FADE_MS,
        activeSoundscapeId: null,
        preCombatSnapshot: null,
        stopUnmanaged: true
      });
      return;
    }

    if (keepCategory) {
      if (currentIds.includes(trackSetId)) {
        const nextIds = currentIds.filter(id => id !== trackSetId);
        delete nextVolumes[trackSetId];
        await this.applyMix(nextIds, {
          volumes: nextVolumes,
          fadeMs: ts.fadeMs ?? DEFAULT_FADE_MS,
          activeSoundscapeId: nextIds.length > 0 ? (state.activeSoundscapeId ?? null) : null,
          preCombatSnapshot: state.preCombatSnapshot
        });
      } else {
        nextVolumes[trackSetId] = nextVolumes[trackSetId] ?? ts.defaultVolume ?? 0.7;
        await this.applyMix([...currentIds, trackSetId], {
          volumes: nextVolumes,
          fadeMs: ts.fadeMs ?? DEFAULT_FADE_MS,
          activeSoundscapeId: state.activeSoundscapeId ?? null,
          preCombatSnapshot: state.preCombatSnapshot
        });
      }
      return;
    }

    // Default Play: replace other active Track Sets in the same category, keep other categories running
    const nextIds = currentIds.filter(id => {
      if (id === trackSetId) return false;
      if (!ts.categoryId) return true;
      const other = AudioManagerStore.getTrackSet(id);
      if (other && other.categoryId === ts.categoryId) {
        delete nextVolumes[id];
        return false;
      }
      return true;
    });
    nextIds.push(trackSetId);
    nextVolumes[trackSetId] = nextVolumes[trackSetId] ?? ts.defaultVolume ?? 0.7;

    await this.applyMix(nextIds, {
      volumes: nextVolumes,
      fadeMs: ts.fadeMs ?? DEFAULT_FADE_MS,
      activeSoundscapeId: state.activeSoundscapeId ?? null,
      preCombatSnapshot: state.preCombatSnapshot
    });
  }

  static async stopTrackSet(trackSetId) {
    if (!game.user.isGM) return;
    const state = AudioManagerStore.getRuntimeState();
    const ts = AudioManagerStore.getTrackSet(trackSetId);
    const nextIds = (state.activeTrackSetIds ?? []).filter(id => id !== trackSetId);
    const nextVolumes = { ...(state.activeTrackSetVolumes ?? {}) };
    delete nextVolumes[trackSetId];
    await this.applyMix(nextIds, {
      volumes: nextVolumes,
      fadeMs: ts?.fadeMs ?? DEFAULT_FADE_MS,
      activeSoundscapeId: nextIds.length > 0 ? (state.activeSoundscapeId ?? null) : null,
      preCombatSnapshot: nextIds.length > 0 ? state.preCombatSnapshot : null
    });
  }

  /**
   * Snapshot the currently playing Track Sets and their actual live Foundry volumes
   * so the GM can save the current live mix as a Soundscape preset in one click.
   * @returns {Array<{ id: string, type: "trackset", trackSetId: string, volume: number }>}
   */
  static getCurrentMixItems() {
    const state = AudioManagerStore.getRuntimeState();
    const activeIds = state.activeTrackSetIds ?? [];
    const tsState = state.trackSetState ?? {};
    const volOverrides = state.activeTrackSetVolumes ?? {};
    const items = [];

    for (const tsId of activeIds) {
      const ts = AudioManagerStore.getTrackSet(tsId);
      if (!ts) continue;
      let vol = volOverrides[tsId] ?? ts.defaultVolume ?? 0.7;
      const playingEntry = tsState[tsId];
      if (playingEntry) {
        const snd = game.playlists.get(playingEntry.playlistId)?.sounds.get(playingEntry.soundId);
        if (snd && typeof snd.volume === "number") vol = snd.volume;
      }
      items.push({
        id: `it_${foundry.utils.randomID(8)}`,
        type: "trackset",
        trackSetId: tsId,
        volume: Math.clamp(Number(vol), 0, 1)
      });
    }
    return items;
  }

  /* -------------------------------------------- */
  /*  Soundscape Preset Transitions               */
  /* -------------------------------------------- */

  static async playSoundscape(soundscapeId, { keepLayers = false, preserveSnapshot = false } = {}) {
    if (!game.user.isGM) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.GMOnly"));
      return;
    }

    const soundscape = AudioManagerStore.getSoundscape(soundscapeId);
    if (!soundscape) return;

    const state = AudioManagerStore.getRuntimeState();
    const scItems = (soundscape.items ?? []).filter(i => i.type === "trackset" && i.trackSetId);
    const scTrackSetIds = scItems.map(i => i.trackSetId);
    const nextIds = keepLayers
      ? [...(state.activeTrackSetIds ?? []).filter(id => !scTrackSetIds.includes(id)), ...scTrackSetIds]
      : scTrackSetIds;
    const nextVolumes = keepLayers ? { ...(state.activeTrackSetVolumes ?? {}) } : {};
    for (const item of scItems) {
      nextVolumes[item.trackSetId] = Math.clamp(Number(item.volume ?? 0.7), 0, 1);
    }

    await this.applyMix(nextIds, {
      volumes: nextVolumes,
      fadeMs: soundscape.fadeMs ?? DEFAULT_FADE_MS,
      activeSoundscapeId: keepLayers ? state.activeSoundscapeId : soundscapeId,
      primaryId: keepLayers ? (state.primaryId ?? soundscapeId) : soundscapeId,
      layerIds: keepLayers ? [...new Set([...(state.layerIds ?? []), soundscapeId])] : [],
      preCombatSnapshot: preserveSnapshot ? state.preCombatSnapshot : null
    });
  }

  static async toggleLayer(soundscapeId) {
    if (!game.user.isGM) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.GMOnly"));
      return;
    }

    const soundscape = AudioManagerStore.getSoundscape(soundscapeId);
    if (!soundscape) return;

    const state = AudioManagerStore.getRuntimeState();
    const scItems = (soundscape.items ?? []).filter(i => i.type === "trackset" && i.trackSetId);
    const scIds = scItems.map(i => i.trackSetId);
    const activeSet = new Set(state.activeTrackSetIds ?? []);
    const allActive = scIds.length > 0 && scIds.every(id => activeSet.has(id));

    if (allActive) {
      await this.stopSoundscape(soundscapeId);
    } else {
      await this.playSoundscape(soundscapeId, { keepLayers: true, preserveSnapshot: true });
    }
  }

  static async addLayer(soundscapeId, { preserveSnapshot = true } = {}) {
    await this.playSoundscape(soundscapeId, { keepLayers: true, preserveSnapshot });
  }

  static async stopSoundscape(soundscapeId) {
    if (!game.user.isGM) return;
    const state = AudioManagerStore.getRuntimeState();
    const soundscape = AudioManagerStore.getSoundscape(soundscapeId);
    const scIds = new Set(
      (soundscape?.items ?? []).filter(i => i.type === "trackset" && i.trackSetId).map(i => i.trackSetId)
    );
    const nextIds = (state.activeTrackSetIds ?? []).filter(id => !scIds.has(id));
    const nextVolumes = { ...(state.activeTrackSetVolumes ?? {}) };
    for (const id of scIds) delete nextVolumes[id];
    await this.applyMix(nextIds, {
      volumes: nextVolumes,
      fadeMs: soundscape?.fadeMs ?? DEFAULT_FADE_MS,
      activeSoundscapeId: state.activeSoundscapeId === soundscapeId ? null : state.activeSoundscapeId,
      primaryId: state.primaryId === soundscapeId ? null : state.primaryId,
      layerIds: (state.layerIds ?? []).filter(id => id !== soundscapeId),
      preCombatSnapshot: nextIds.length > 0 ? state.preCombatSnapshot : null
    });
  }

  static async stopAll({ fadeMs = 1000 } = {}) {
    if (!game.user.isGM) return;
    const safeFade = Math.max(0, Math.round(Number(fadeMs) || 0));
    const currentState = AudioManagerStore.getRuntimeState();
    if ((currentState.activeTrackSetIds?.length ?? 0) > 0) {
      this.#lastStoppedMix = {
        activeTrackSetIds: [...(currentState.activeTrackSetIds ?? [])],
        activeTrackSetVolumes: foundry.utils.deepClone(currentState.activeTrackSetVolumes ?? {}),
        activeSoundscapeId: currentState.activeSoundscapeId ?? null,
        primaryId: currentState.primaryId ?? null,
        layerIds: [...(currentState.layerIds ?? [])],
        preCombatSnapshot: currentState.preCombatSnapshot
          ? foundry.utils.deepClone(currentState.preCombatSnapshot)
          : null
      };
    }
    const hadBroadcastStingers = Array.from(this.#activeStingers.values()).some(e => e.broadcast && !e.pending);
    for (const entry of this.#activeStingers.values()) {
      if (entry.timerId) clearTimeout(entry.timerId);
      if (entry.sound?.playing) entry.sound.stop({ fade: Math.min(safeFade, 300), volume: 0 });
    }
    this.#activeStingers.clear();
    this.#stingerVolumeEmitters.clear();
    if (hadBroadcastStingers) {
      this.#emitSocket(SOCKET_EVENTS.STINGER_STOP_ALL, { fadeMs: safeFade });
    }
    await this.applyMix([], { fadeMs: safeFade, activeSoundscapeId: null, primaryId: null, layerIds: [], preCombatSnapshot: null });
    Hooks.callAll(HOOKS.STATE_CHANGED);
  }

  /**
   * Whether a stopped mix snapshot is available to restore after Fade Out All.
   * @returns {boolean}
   */
  static hasLastStoppedMix() {
    if (!this.#lastStoppedMix) return false;
    return (this.#lastStoppedMix.activeTrackSetIds ?? []).some(id => Boolean(AudioManagerStore.getTrackSet(id)));
  }

  /**
   * Restore the Track Set mix that was active immediately before Fade Out All.
   */
  static async resumeLastMix() {
    if (!game.user.isGM || !this.#lastStoppedMix) return;
    const snapshot = this.#lastStoppedMix;
    const validIds = (snapshot.activeTrackSetIds ?? []).filter(id => Boolean(AudioManagerStore.getTrackSet(id)));
    this.#lastStoppedMix = null;
    if (validIds.length === 0) {
      Hooks.callAll(HOOKS.STATE_CHANGED);
      return;
    }
    await this.applyMix(validIds, {
      volumes: snapshot.activeTrackSetVolumes ?? {},
      fadeMs: DEFAULT_FADE_MS,
      activeSoundscapeId: snapshot.activeSoundscapeId ?? null,
      primaryId: snapshot.primaryId ?? null,
      layerIds: snapshot.layerIds ?? [],
      preCombatSnapshot: snapshot.preCombatSnapshot
    });
  }

  static #trackSetHasPlayingTrack(trackSet) {
    if (!trackSet) return false;
    return (trackSet.tracks ?? []).some(tr =>
      Boolean(game.playlists.get(tr.playlistId)?.sounds.get(tr.soundId)?.playing)
    );
  }

  /**
   * Reconcile stored runtimeState against Foundry's actual playing tracks so
   * stopping tracks in the Live Mixer or Playlists sidebar clears stale active cards.
   */
  static async reconcileRuntimeState() {
    if (!game.user.isGM || this.#reconciling) return false;
    const state = AudioManagerStore.getRuntimeState();
    const currentIds = state.activeTrackSetIds ?? [];
    if (currentIds.length === 0) return false;

    const nextIds = currentIds.filter(id => this.#trackSetHasPlayingTrack(AudioManagerStore.getTrackSet(id)));
    if (nextIds.length === currentIds.length) return false;

    const nextVolumes = { ...(state.activeTrackSetVolumes ?? {}) };
    for (const id of currentIds) {
      if (!nextIds.includes(id)) delete nextVolumes[id];
    }

    this.#reconciling = true;
    try {
      await AudioManagerStore.setRuntimeState({
        activeTrackSetIds: nextIds,
        activeTrackSetVolumes: nextVolumes,
        activeSoundscapeId: nextIds.length > 0 ? state.activeSoundscapeId : null,
        primaryId: nextIds.length > 0 ? state.primaryId : null,
        layerIds: nextIds.length > 0 ? (state.layerIds ?? []) : [],
        preCombatSnapshot: nextIds.length > 0 ? state.preCombatSnapshot : null,
        trackSetState: nextIds.length > 0 ? state.trackSetState : {}
      });
      Hooks.callAll(HOOKS.STATE_CHANGED);
      return true;
    } finally {
      this.#reconciling = false;
    }
  }

  /* -------------------------------------------- */
  /*  Core Diff & Sync                            */
  /* -------------------------------------------- */

  /**
   * Backwards-compatible wrapper used by TriggerManager (Scene & Combat automation).
   */
  static async applyState(
    primaryId,
    layerIds = [],
    { fadeMs = DEFAULT_FADE_MS, preCombatSnapshot = null, trackSetStateOverride = null } = {}
  ) {
    const activeScIds = [primaryId, ...layerIds].filter(Boolean);
    const tsIds = [];
    const volumes = {};
    for (const scId of activeScIds) {
      const sc = AudioManagerStore.getSoundscape(scId);
      if (!sc) continue;
      for (const item of sc.items ?? []) {
        if (item.type === "trackset" && item.trackSetId) {
          if (!tsIds.includes(item.trackSetId)) tsIds.push(item.trackSetId);
          volumes[item.trackSetId] = Math.clamp(Number(item.volume ?? 0.7), 0, 1);
        }
      }
    }
    await this.applyMix(tsIds, {
      volumes,
      fadeMs,
      activeSoundscapeId: primaryId ?? null,
      primaryId: primaryId ?? null,
      layerIds: layerIds.filter(id => id && id !== primaryId),
      preCombatSnapshot,
      trackSetStateOverride
    });
  }

  static async applyMix(
    trackSetIds = [],
    {
      volumes = {},
      fadeMs = DEFAULT_FADE_MS,
      activeSoundscapeId = null,
      primaryId = null,
      layerIds = [],
      preCombatSnapshot = null,
      trackSetStateOverride = null,
      stopUnmanaged = false
    } = {}
  ) {
    const defaultFade = Math.max(0, Math.round(Number(fadeMs ?? DEFAULT_FADE_MS) || 0));
    const nextTrackSetState = {};
    const uniqueIds = [...new Set(trackSetIds.filter(Boolean))];
    if (uniqueIds.length > 0) {
      this.#lastStoppedMix = null;
    }

    /** @type {Map<string, Map<string, { volume: number, repeat: boolean, fadeMs: number }>>} */
    const desiredSounds = new Map();
    const addDesiredSound = (playlistId, soundId, spec) => {
      if (!desiredSounds.has(playlistId)) desiredSounds.set(playlistId, new Map());
      desiredSounds.get(playlistId).set(soundId, spec);
    };

    const resolvedVolumes = {};
    const activatedIds = [];
    const missingNames = [];
    for (const tsId of uniqueIds) {
      const trackSet = AudioManagerStore.getTrackSet(tsId);
      if (!trackSet) continue;
      const validTracks = (trackSet.tracks ?? []).filter(t => game.playlists.get(t.playlistId)?.sounds.get(t.soundId));
      if (validTracks.length === 0) {
        missingNames.push(trackSet.name);
        continue;
      }
      activatedIds.push(tsId);

      let chosen = null;
      let chosenIdx = 0;

      if (trackSetStateOverride?.[tsId]) {
        const ov = trackSetStateOverride[tsId];
        const idx = validTracks.findIndex(t => t.playlistId === ov.playlistId && t.soundId === ov.soundId);
        if (idx >= 0) {
          chosen = validTracks[idx];
          chosenIdx = idx;
        }
      }

      // Smart continuity: keep already-playing track from this Track Set going
      if (!chosen) {
        const playingIdx = validTracks.findIndex(
          t => game.playlists.get(t.playlistId)?.sounds.get(t.soundId)?.playing
        );
        if (playingIdx >= 0) {
          chosen = validTracks[playingIdx];
          chosenIdx = playingIdx;
        }
      }

      if (!chosen) {
        chosenIdx = trackSet.mode === "shuffle"
          ? Math.floor(Math.random() * validTracks.length)
          : 0;
        chosen = validTracks[chosenIdx];
      }

      nextTrackSetState[tsId] = {
        playlistId: chosen.playlistId,
        soundId: chosen.soundId,
        index: chosenIdx
      };

      const vol = Math.clamp(Number(volumes[tsId] ?? trackSet.defaultVolume ?? 0.7), 0, 1);
      resolvedVolumes[tsId] = vol;
      const tsFade = Math.max(0, Math.round(Number(trackSet.fadeMs ?? defaultFade) || 0));

      addDesiredSound(chosen.playlistId, chosen.soundId, {
        volume: vol,
        repeat: validTracks.length === 1,
        fadeMs: tsFade
      });
    }

    const prevState = AudioManagerStore.getRuntimeState();
    const prevManagedByPlaylist = new Map();
    for (const entry of Object.values(prevState.trackSetState ?? {})) {
      if (!entry?.playlistId || !entry?.soundId) continue;
      if (!prevManagedByPlaylist.has(entry.playlistId)) prevManagedByPlaylist.set(entry.playlistId, new Set());
      prevManagedByPlaylist.get(entry.playlistId).add(entry.soundId);
    }

    const playlistIdsToProcess = new Set([
      ...desiredSounds.keys(),
      ...(stopUnmanaged
        ? game.playlists.filter(p => p.playing).map(p => p.id)
        : prevManagedByPlaylist.keys())
    ]);

    const updatePromises = [];
    for (const playlistId of playlistIdsToProcess) {
      const playlist = game.playlists.get(playlistId);
      if (!playlist || playlist.sounds.size === 0) continue;

      const soundSpecs = desiredSounds.get(playlistId);
      const managedIds = prevManagedByPlaylist.get(playlistId);

      if (!soundSpecs || soundSpecs.size === 0) {
        if (playlist.playing) {
          const playingSounds = playlist.sounds.filter(s => s.playing);
          const toStop = stopUnmanaged
            ? playingSounds
            : playingSounds.filter(s => managedIds?.has(s.id));
          if (toStop.length > 0) {
            const sounds = toStop.map(s => ({ _id: s.id, playing: false, pausedTime: null, fade: defaultFade }));
            const keepPlaying = toStop.length < playingSounds.length;
            updatePromises.push(playlist.update({ playing: keepPlaying, sounds }));
          }
        }
        continue;
      }

      const sounds = [];
      for (const s of playlist.sounds) {
        const spec = soundSpecs.get(s.id);
        if (spec) {
          sounds.push({
            _id: s.id,
            playing: true,
            volume: spec.volume,
            repeat: spec.repeat,
            fade: spec.fadeMs
          });
        } else if (s.playing && (stopUnmanaged || managedIds?.has(s.id))) {
          sounds.push({
            _id: s.id,
            playing: false,
            pausedTime: null,
            fade: defaultFade
          });
        }
      }
      if (sounds.length > 0) {
        updatePromises.push(playlist.update({ playing: true, sounds }));
      }
    }

    await Promise.all(updatePromises);

    await AudioManagerStore.setRuntimeState({
      activeTrackSetIds: activatedIds,
      activeTrackSetVolumes: resolvedVolumes,
      activeSoundscapeId: activatedIds.length > 0 ? activeSoundscapeId : null,
      primaryId,
      layerIds,
      preCombatSnapshot,
      trackSetState: nextTrackSetState
    });

    if (missingNames.length > 0) {
      ui.notifications.warn(game.i18n.format("FAM.Notifications.TrackSetMissingTracks", {
        names: missingNames.join(", ")
      }));
    }
  }

  static get libraryPreviewKey() {
    return this.#libraryPreviewKey;
  }

  /**
   * Toggle a GM-only local audition of a single Foundry PlaylistSound from any Audio Library.
   * Never broadcasts to players.
   */
  static toggleLibraryTrackPreview(playlistId, soundId) {
    const key = `${playlistId}:${soundId}`;
    if (this.#libraryPreviewKey === key) {
      this.stopLibraryTrackPreview();
      return;
    }

    const soundDoc = game.playlists.get(playlistId)?.sounds.get(soundId);
    if (!soundDoc?.path) return;

    this.#startLocalPreview(key, soundDoc.path, {
      volume: Math.clamp(Number(soundDoc.volume ?? 0.7), 0, 1),
      channel: soundDoc.channel || soundDoc.parent?.channel || "interface"
    });
  }

  /**
   * Toggle a local-only GM audition preview for any audio file path (e.g. Import tab).
   * Never broadcasts to players.
   */
  static toggleFilePreview(filePath, channel = "interface") {
    if (!filePath) return;
    const key = `file:${filePath}`;
    if (this.#libraryPreviewKey === key) {
      this.stopLibraryTrackPreview();
      return;
    }
    this.#startLocalPreview(key, filePath, { volume: 0.7, channel });
  }

  static #startLocalPreview(key, path, { volume = 0.7, channel = "interface" } = {}) {
    const token = ++this.#libraryPreviewToken;
    if (this.#libraryPreviewSound?.playing) {
      this.#libraryPreviewSound.stop({ fade: 100, volume: 0 });
    }
    this.#libraryPreviewSound = null;
    this.#libraryPreviewKey = key;
    Hooks.callAll(HOOKS.STATE_CHANGED);

    const context = game.audio[channel] ?? game.audio.interface;
    game.audio.play(path, {
      volume: Math.clamp(Number(volume ?? 0.7), 0, 1),
      loop: false,
      context
    }).then(soundObj => {
      if (this.#libraryPreviewToken !== token) {
        soundObj?.stop?.();
        return;
      }
      if (!soundObj || soundObj.failed) {
        this.#libraryPreviewKey = null;
        this.#libraryPreviewSound = null;
        Hooks.callAll(HOOKS.STATE_CHANGED);
        return;
      }
      this.#libraryPreviewSound = soundObj;
      const cleanup = () => {
        if (this.#libraryPreviewToken !== token) return;
        this.#libraryPreviewKey = null;
        this.#libraryPreviewSound = null;
        Hooks.callAll(HOOKS.STATE_CHANGED);
      };
      soundObj.addEventListener("end", cleanup, { once: true });
      soundObj.addEventListener("stop", cleanup, { once: true });
    }).catch(() => {
      if (this.#libraryPreviewToken === token) {
        this.#libraryPreviewKey = null;
        this.#libraryPreviewSound = null;
        Hooks.callAll(HOOKS.STATE_CHANGED);
      }
    });
  }

  static stopLibraryTrackPreview() {
    if (!this.#libraryPreviewKey && !this.#libraryPreviewSound) return;
    this.#libraryPreviewToken++;
    if (this.#libraryPreviewSound?.playing) {
      this.#libraryPreviewSound.stop({ fade: 100, volume: 0 });
    }
    this.#libraryPreviewSound = null;
    this.#libraryPreviewKey = null;
    Hooks.callAll(HOOKS.STATE_CHANGED);
  }

  /* -------------------------------------------- */
  /*  Local Soundscape Preview (GM-only)          */
  /* -------------------------------------------- */

  static get isPreviewingSoundscape() {
    return this.#previewActive;
  }

  static isPreviewingFor(ownerId) {
    return this.#previewActive && (!ownerId || this.#previewOwnerId === ownerId);
  }

  /**
   * Start a local-only preview of a draft soundscape so the GM can balance
   * track/playlist/trackset volumes without broadcasting to players.
   * Locally ducks any currently playing live tracks and restores them on stop.
   * @param {object} draftSoundscape
   * @param {object} [options]
   * @param {string|null} [options.ownerId=null]
   */
  static startSoundscapePreview(draftSoundscape, { ownerId = null } = {}) {
    // Advance token so any in-flight Sound#load() from a prior preview won't start playing
    const token = ++this.#previewToken;
    this.#previewOwnerId = ownerId;

    // Stop any previous preview sounds first (without un-ducking live audio yet)
    for (const sounds of this.#previewSounds.values()) {
      for (const s of sounds) s.stop({ fade: 150, volume: 0 });
    }
    this.#previewSounds.clear();

    // Duck any currently playing live PlaylistSounds locally on this client
    if (!this.#previewActive) {
      this.#duckedLiveSounds.clear();
      for (const playlist of game.playlists) {
        for (const ps of playlist.sounds) {
          if (ps.playing && ps.sound?.playing) {
            this.#duckedLiveSounds.add(ps);
            ps.sound.fade(0, { duration: 250 });
          }
        }
      }
    }

    this.#previewActive = true;
    Hooks.callAll(HOOKS.STATE_CHANGED);

    const spawnLocalSound = (itemId, playlistSound, volume, loop) => {
      if (!playlistSound?.path) return null;
      const context = playlistSound.context ?? game.audio.music;
      const sound = game.audio.create({ src: playlistSound.path, context, singleton: false });
      sound.load().then(() => {
        if (token !== this.#previewToken || sound.failed) return;
        if (!this.#previewSounds.get(itemId)?.includes(sound)) return;
        sound.play({
          loop: Boolean(loop),
          volume: Math.clamp(Number(volume ?? 0.7), 0, 1),
          fade: 250
        });
      }).catch(() => {});
      return sound;
    };

    for (const item of draftSoundscape?.items ?? []) {
      const created = [];
      const vol = Math.clamp(Number(item.volume ?? 0.7), 0, 1);

      if (item.type === "sound") {
        const ps = game.playlists.get(item.playlistId)?.sounds.get(item.soundId);
        const s = spawnLocalSound(item.id, ps, vol, item.repeat ?? true);
        if (s) created.push(s);
      } else if (item.type === "playlist") {
        const pl = game.playlists.get(item.playlistId);
        if (pl && pl.sounds.size > 0) {
          if (pl.mode === CONST.PLAYLIST_MODES.SIMULTANEOUS) {
            for (const ps of pl.sounds) {
              const s = spawnLocalSound(item.id, ps, vol, ps.repeat ?? true);
              if (s) created.push(s);
            }
          } else {
            const firstId = pl.playbackOrder[0] ?? pl.sounds.contents[0]?.id;
            const ps = pl.sounds.get(firstId);
            const s = spawnLocalSound(item.id, ps, vol, true);
            if (s) created.push(s);
          }
        }
      } else if (item.type === "trackset") {
        const ts = this.#resolveTrackSet(item);
        const valid = (ts?.tracks ?? [])
          .map(t => game.playlists.get(t.playlistId)?.sounds.get(t.soundId))
          .filter(Boolean);
        if (valid.length > 0) {
          const ps = ts.mode === "shuffle"
            ? valid[Math.floor(Math.random() * valid.length)]
            : valid[0];
          const s = spawnLocalSound(item.id, ps, vol, true);
          if (s) created.push(s);
        }
      }

      if (created.length > 0) this.#previewSounds.set(item.id, created);
    }
  }

  /**
   * Adjust the live local preview volume for a single item while previewing.
   * @param {string} itemId
   * @param {number} volume
   */
  static updatePreviewItemVolume(itemId, volume) {
    if (!this.#previewActive) return;
    const sounds = this.#previewSounds.get(itemId);
    if (!sounds) return;
    const clamped = Math.clamp(Number(volume), 0, 1);
    for (const s of sounds) {
      if (s.playing) s.fade(clamped, { duration: 80 });
    }
  }

  /**
   * Stop local preview audio for a single removed item.
   * @param {string} itemId
   */
  static stopPreviewItem(itemId) {
    const sounds = this.#previewSounds.get(itemId);
    if (!sounds) return;
    for (const s of sounds) s.stop({ fade: 150, volume: 0 });
    this.#previewSounds.delete(itemId);
  }

  /**
   * Stop the local soundscape preview and smoothly restore whatever live
   * audio was playing before the preview started.
   */
  static stopSoundscapePreview({ ownerId = null } = {}) {
    if (!this.#previewActive) return;
    if (ownerId && this.#previewOwnerId && this.#previewOwnerId !== ownerId) return;
    this.#previewToken++;

    for (const sounds of this.#previewSounds.values()) {
      for (const s of sounds) s.stop({ fade: 250, volume: 0 });
    }
    this.#previewSounds.clear();

    for (const ps of this.#duckedLiveSounds) {
      if (ps.playing && ps.sound?.playing) {
        ps.sound.fade(ps.volume, { duration: 300 });
      }
    }
    this.#duckedLiveSounds.clear();
    this.#previewActive = false;
    this.#previewOwnerId = null;
    Hooks.callAll(HOOKS.STATE_CHANGED);
  }

  /* -------------------------------------------- */
  /*  One-Shot SFX / Stingers                     */
  /* -------------------------------------------- */

  /**
   * Play a saved stinger (single or multi-track combo with optional delays) for all clients.
   * @param {string} stingerId
   */
  static playStinger(stingerId) {
    if (!game.user.isGM) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.GMOnly"));
      return;
    }

    const stinger = AudioManagerStore.getStinger(stingerId);
    if (!stinger) return;
    this.playStingerData(stinger, { broadcast: true });
  }

  /**
   * Play an arbitrary stinger payload (used by both live playback and the editor's Preview button).
   * @param {object} stinger
   * @param {object} [options]
   * @param {boolean} [options.broadcast=true]  Broadcast to all connected clients (false = local GM preview)
   */
  static playStingerData(stinger, { broadcast = true } = {}) {
    const tracks = stinger.tracks ?? [];
    const channel = stinger.channel || "interface";
    let playedAny = false;

    for (const track of tracks) {
      const playlist = game.playlists.get(track.playlistId);
      const soundDoc = playlist?.sounds.get(track.soundId);
      if (!soundDoc?.path) continue;
      playedAny = true;

      const delaySec = Math.max(0, Number(track.delaySec ?? 0) || 0);
      const delayMs = Math.round(delaySec * 1000);
      const volume = Math.clamp(Number(track.volume ?? 0.9), 0, 1);
      const entryId = `sfx_${foundry.utils.randomID(8)}`;

      const entry = {
        id: entryId,
        stingerId: stinger.id ?? null,
        stingerName: stinger.name || "SFX",
        soundName: soundDoc.name,
        playlistName: playlist.name,
        volume,
        preMuteVolume: volume > 0 ? volume : 0.9,
        channel,
        broadcast: Boolean(broadcast),
        pending: delayMs > 0,
        delaySec,
        timerId: null,
        sound: null
      };

      this.#activeStingers.set(entryId, entry);

      const triggerPlayback = () => {
        const current = this.#activeStingers.get(entryId);
        if (!current) return; // Cancelled before firing
        current.timerId = null;
        current.pending = false;

        if (current.broadcast) {
          this.#emitSocket(SOCKET_EVENTS.STINGER_PLAY, {
            entryId,
            src: soundDoc.path,
            volume: current.volume,
            channel
          });
        }

        const context = game.audio[channel] ?? game.audio.interface;
        game.audio.play(soundDoc.path, {
          volume: current.volume,
          loop: false,
          context
        }).then(soundObj => {
          const live = this.#activeStingers.get(entryId);
          if (!live) {
            soundObj?.stop?.();
            return;
          }
          if (!soundObj || soundObj.failed) {
            this.#activeStingers.delete(entryId);
            this.#stingerVolumeEmitters.delete(entryId);
            Hooks.callAll(HOOKS.STATE_CHANGED);
            return;
          }
          live.sound = soundObj;
          const cleanup = () => {
            this.#stingerVolumeEmitters.delete(entryId);
            if (this.#activeStingers.delete(entryId)) {
              Hooks.callAll(HOOKS.STATE_CHANGED);
            }
          };
          soundObj.addEventListener("end", cleanup, { once: true });
          soundObj.addEventListener("stop", cleanup, { once: true });
          Hooks.callAll(HOOKS.STATE_CHANGED);
        }).catch(() => {
          this.#stingerVolumeEmitters.delete(entryId);
          this.#activeStingers.delete(entryId);
          Hooks.callAll(HOOKS.STATE_CHANGED);
        });
      };

      if (delayMs > 0) {
        entry.timerId = setTimeout(triggerPlayback, delayMs);
      } else {
        triggerPlayback();
      }
    }

    if (playedAny) {
      Hooks.callAll(HOOKS.STATE_CHANGED);
    } else {
      ui.notifications.warn(game.i18n.format("FAM.Notifications.StingerMissing", { name: stinger.name || "Stinger" }));
    }
  }

  /**
   * Return metadata for all currently playing or queued broadcast SFX stinger tracks.
   * Local GM previews (`broadcast: false`) stay isolated from the main Live Mixer.
   */
  static getActiveStingers() {
    const list = [];
    for (const entry of this.#activeStingers.values()) {
      if (!entry.broadcast) continue;
      list.push({
        id: entry.id,
        stingerId: entry.stingerId ?? null,
        stingerName: entry.stingerName,
        soundName: entry.soundName,
        playlistName: entry.playlistName,
        volume: entry.volume,
        sliderValue: volumeToSlider(entry.volume),
        volumePercent: volumeToPercent(entry.volume),
        muted: entry.volume === 0,
        channel: entry.channel,
        pending: entry.pending,
        delaySec: entry.delaySec
      });
    }
    return list;
  }

  static #emitStingerVolume(entryId, volume) {
    let emitter = this.#stingerVolumeEmitters.get(entryId);
    if (!emitter) {
      emitter = foundry.utils.debounce(vol => {
        this.#emitSocket(SOCKET_EVENTS.STINGER_VOLUME, { entryId, volume: vol });
      }, 100);
      this.#stingerVolumeEmitters.set(entryId, emitter);
    }
    emitter(volume);
  }

  static setStingerTrackVolume(entryId, volume) {
    const entry = this.#activeStingers.get(entryId);
    if (!entry) return;
    const clamped = Math.clamp(Number(volume), 0, 1);
    entry.volume = clamped;
    if (clamped > 0) entry.preMuteVolume = clamped;
    if (entry.sound?.playing) entry.sound.fade(clamped, { duration: 80 });
    if (entry.broadcast && !entry.pending) this.#emitStingerVolume(entryId, clamped);
  }

  static toggleStingerTrackMute(entryId) {
    const entry = this.#activeStingers.get(entryId);
    if (!entry) return;
    if (entry.volume > 0) {
      entry.preMuteVolume = entry.volume;
      entry.volume = 0;
    } else {
      entry.volume = entry.preMuteVolume || 0.9;
    }
    if (entry.sound?.playing) entry.sound.fade(entry.volume, { duration: 80 });
    if (entry.broadcast && !entry.pending) {
      this.#emitSocket(SOCKET_EVENTS.STINGER_VOLUME, { entryId, volume: entry.volume });
    }
    Hooks.callAll(HOOKS.STATE_CHANGED);
  }

  static stopStingerTrack(entryId) {
    const entry = this.#activeStingers.get(entryId);
    if (!entry) return;
    if (entry.timerId) clearTimeout(entry.timerId);
    if (entry.sound?.playing) entry.sound.stop({ fade: 150, volume: 0 });
    if (entry.broadcast && !entry.pending) {
      this.#emitSocket(SOCKET_EVENTS.STINGER_STOP, { entryId, fadeMs: 150 });
    }
    this.#stingerVolumeEmitters.delete(entryId);
    this.#activeStingers.delete(entryId);
    Hooks.callAll(HOOKS.STATE_CHANGED);
  }

  /**
   * Stop all currently playing or queued tracks belonging to a given Stinger ID.
   * @param {string} stingerId
   */
  static stopStinger(stingerId) {
    if (!stingerId) return;
    let stopped = false;
    for (const [entryId, entry] of [...this.#activeStingers.entries()]) {
      if (entry.stingerId !== stingerId || !entry.broadcast) continue;
      if (entry.timerId) clearTimeout(entry.timerId);
      if (entry.sound?.playing) entry.sound.stop({ fade: 150, volume: 0 });
      if (!entry.pending) {
        this.#emitSocket(SOCKET_EVENTS.STINGER_STOP, { entryId, fadeMs: 150 });
      }
      this.#stingerVolumeEmitters.delete(entryId);
      this.#activeStingers.delete(entryId);
      stopped = true;
    }
    if (stopped) Hooks.callAll(HOOKS.STATE_CHANGED);
  }

  /** Whether any local-only stinger preview track is currently playing or queued. */
  static get isPreviewingStinger() {
    for (const entry of this.#activeStingers.values()) {
      if (!entry.broadcast) return true;
    }
    return false;
  }

  /** Stop all local-only stinger preview tracks (never touches broadcast stingers). */
  static stopPreviewStingers() {
    let stopped = false;
    for (const [id, entry] of Array.from(this.#activeStingers.entries())) {
      if (entry.broadcast) continue;
      if (entry.timerId) clearTimeout(entry.timerId);
      if (entry.sound?.playing) entry.sound.stop({ fade: 120, volume: 0 });
      this.#stingerVolumeEmitters.delete(id);
      this.#activeStingers.delete(id);
      stopped = true;
    }
    if (stopped) Hooks.callAll(HOOKS.STATE_CHANGED);
  }

  /* -------------------------------------------- */
  /*  Live Mixer Helpers                          */
  /* -------------------------------------------- */

  static getActiveTracks() {
    const tracks = [];
    for (const playlist of game.playlists) {
      for (const sound of playlist.sounds) {
        if (!sound.playing) continue;
        const key = `${playlist.id}:${sound.id}`;
        const volume = Number(sound.volume ?? 0.5);
        const tsMatch = this.findActiveTrackSetForSound(playlist.id, sound.id);
        tracks.push({
          key,
          playlistId: playlist.id,
          playlistName: playlist.name,
          soundId: sound.id,
          soundName: sound.name,
          volume,
          sliderValue: volumeToSlider(volume),
          volumePercent: volumeToPercent(volume),
          muted: volume === 0,
          repeat: Boolean(sound.repeat),
          channel: sound.channel || playlist.channel || "music",
          inTrackSet: Boolean(tsMatch && (tsMatch.trackSet.tracks?.length ?? 0) > 1)
        });
      }
    }
    return tracks;
  }

  static #syncTrackSetVolumeDebounced = foundry.utils.debounce(async (tsId, volume) => {
    const state = AudioManagerStore.getRuntimeState();
    if (!(state.activeTrackSetIds ?? []).includes(tsId)) return;
    const nextVolumes = { ...(state.activeTrackSetVolumes ?? {}), [tsId]: volume };
    await AudioManagerStore.setRuntimeState({ ...state, activeTrackSetVolumes: nextVolumes });
  }, 300);

  static setTrackVolume(playlistId, soundId, volume) {
    const sound = game.playlists.get(playlistId)?.sounds.get(soundId);
    if (!sound) return;
    const clamped = Math.clamp(Number(volume), 0, 1);
    const key = `${playlistId}:${soundId}`;
    const tsMatch = this.findActiveTrackSetForSound(playlistId, soundId);
    if (clamped > 0) {
      this.#preMuteVolumes.set(key, clamped);
      if (tsMatch) this.#preMuteVolumes.set(`ts:${tsMatch.stateKey}`, clamped);
    }
    if (tsMatch) this.#syncTrackSetVolumeDebounced(tsMatch.stateKey, clamped);
    // Update local source, fade immediately, and keep Foundry's Currently Playing slider in sync
    sound.updateSource({ volume: clamped });
    sound.sound?.fade(clamped, { duration: 100 });
    const dirSlider = ui.playlists?.element?.querySelector(
      `.sound[data-playlist-id="${playlistId}"][data-sound-id="${soundId}"] .sound-volume`
    );
    if (dirSlider) {
      const inputVal = volumeToSlider(clamped);
      dirSlider.value = inputVal;
      if (foundry.audio.AudioHelper.volumeToPercentage) {
        dirSlider.dataset.tooltipText = foundry.audio.AudioHelper.volumeToPercentage(inputVal);
      }
    }
    sound.debounceVolume(clamped);
  }

  static async toggleTrackMute(playlistId, soundId) {
    const sound = game.playlists.get(playlistId)?.sounds.get(soundId);
    if (!sound) return;
    const key = `${playlistId}:${soundId}`;
    const tsMatch = this.findActiveTrackSetForSound(playlistId, soundId);
    if (sound.volume > 0) {
      this.#preMuteVolumes.set(key, sound.volume);
      if (tsMatch) this.#preMuteVolumes.set(`ts:${tsMatch.stateKey}`, sound.volume);
      await sound.update({ volume: 0 });
    } else {
      const restore = this.#preMuteVolumes.get(key)
        ?? (tsMatch ? this.#preMuteVolumes.get(`ts:${tsMatch.stateKey}`) : undefined)
        ?? tsMatch?.trackSet?.defaultVolume
        ?? 0.5;
      await sound.update({ volume: restore });
    }
  }

  static async stopTrack(playlistId, soundId) {
    const playlist = game.playlists.get(playlistId);
    const sound = playlist?.sounds.get(soundId);
    if (!playlist || !sound) return;
    await playlist.stopSound(sound);
    await this.reconcileRuntimeState();
  }
}
