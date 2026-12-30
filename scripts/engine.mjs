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
  /** @type {Map<string, { id: string, stingerName: string, soundName: string, playlistName: string, volume: number, preMuteVolume: number, channel: string, broadcast: boolean, pending: boolean, delaySec: number, timerId: number|null, sound: Sound|null }>} */
  static #activeStingers = new Map();
  /** @type {Map<string, Sound>} Remote client stinger sounds keyed by entryId */
  static #remoteStingerSounds = new Map();
  /** @type {Set<string>} Remote entryIds cancelled while still loading */
  static #cancelledRemoteStingers = new Set();
  /** @type {Map<string, Function>} Per-entry debounced socket volume emitters */
  static #stingerVolumeEmitters = new Map();
  static #interceptorRegistered = false;
  static #socketRegistered = false;

  /** Local-only soundscape preview state (never broadcast to players) */
  static #previewActive = false;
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
    return item.tracks ? item : null;
  }

  /**
   * Find the active Track Set item currently managing a given (playlistId, soundId).
   * @param {string} playlistId
   * @param {string} soundId
   * @returns {{ item: object, trackSet: object, stateKey: string, soundscape: object, stateEntry: object }|null}
   */
  static findActiveTrackSetForSound(playlistId, soundId) {
    const state = AudioManagerStore.getRuntimeState();
    const trackSetState = state.trackSetState ?? {};
    const activeIds = [state.primaryId, ...(state.layerIds ?? [])].filter(Boolean);

    for (const scId of activeIds) {
      const sc = AudioManagerStore.getSoundscape(scId);
      if (!sc) continue;
      for (const item of sc.items ?? []) {
        if (item.type !== "trackset") continue;
        const trackSet = this.#resolveTrackSet(item);
        if (!trackSet) continue;
        const stateKey = item.trackSetId || item.id;
        const entry = trackSetState[stateKey];
        if (entry && entry.playlistId === playlistId && entry.soundId === soundId) {
          return { item, trackSet, stateKey, soundscape: sc, stateEntry: entry };
        }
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

    const { trackSet, stateKey, soundscape } = match;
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
    const nextTrackSetState = {
      ...(state.trackSetState ?? {}),
      [stateKey]: {
        playlistId: nextTrack.playlistId,
        soundId: nextTrack.soundId,
        index: nextIdx
      }
    };

    await this.applyState(state.primaryId, state.layerIds, {
      fadeMs: soundscape.fadeMs ?? DEFAULT_FADE_MS,
      preCombatSnapshot: state.preCombatSnapshot,
      trackSetStateOverride: nextTrackSetState
    });
  }

  /* -------------------------------------------- */
  /*  Soundscape Transitions                      */
  /* -------------------------------------------- */

  static async playSoundscape(soundscapeId, { keepLayers = false, preserveSnapshot = false } = {}) {
    if (!game.user.isGM) {
      ui.notifications.warn(game.i18n.localize("FAM.Notifications.GMOnly"));
      return;
    }

    const soundscape = AudioManagerStore.getSoundscape(soundscapeId);
    if (!soundscape) return;

    const state = AudioManagerStore.getRuntimeState();
    const nextLayerIds = keepLayers ? state.layerIds.filter(id => id !== soundscapeId) : [];

    await this.applyState(soundscapeId, nextLayerIds, {
      fadeMs: soundscape.fadeMs ?? DEFAULT_FADE_MS,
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

    if (state.primaryId === soundscapeId) {
      await this.applyState(null, state.layerIds, {
        fadeMs: soundscape.fadeMs ?? DEFAULT_FADE_MS,
        preCombatSnapshot: state.preCombatSnapshot
      });
      return;
    }

    const isLayered = state.layerIds.includes(soundscapeId);
    const nextLayerIds = isLayered
      ? state.layerIds.filter(id => id !== soundscapeId)
      : [...state.layerIds, soundscapeId];

    await this.applyState(state.primaryId, nextLayerIds, {
      fadeMs: soundscape.fadeMs ?? DEFAULT_FADE_MS,
      preCombatSnapshot: state.preCombatSnapshot
    });
  }

  static async addLayer(soundscapeId, { preserveSnapshot = true } = {}) {
    if (!game.user.isGM) return;
    const soundscape = AudioManagerStore.getSoundscape(soundscapeId);
    if (!soundscape) return;

    const state = AudioManagerStore.getRuntimeState();
    if (state.primaryId === soundscapeId || state.layerIds.includes(soundscapeId)) return;

    await this.applyState(state.primaryId, [...state.layerIds, soundscapeId], {
      fadeMs: soundscape.fadeMs ?? DEFAULT_FADE_MS,
      preCombatSnapshot: preserveSnapshot ? state.preCombatSnapshot : null
    });
  }

  static async stopSoundscape(soundscapeId) {
    if (!game.user.isGM) return;
    const state = AudioManagerStore.getRuntimeState();
    const soundscape = AudioManagerStore.getSoundscape(soundscapeId);
    const nextPrimary = state.primaryId === soundscapeId ? null : state.primaryId;
    const nextLayers = state.layerIds.filter(id => id !== soundscapeId);
    await this.applyState(nextPrimary, nextLayers, {
      fadeMs: soundscape?.fadeMs ?? DEFAULT_FADE_MS,
      preCombatSnapshot: state.preCombatSnapshot
    });
  }

  static async stopAll({ fadeMs = 1000 } = {}) {
    if (!game.user.isGM) return;
    const safeFade = Math.max(0, Math.round(Number(fadeMs) || 0));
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
    await this.applyState(null, [], { fadeMs: safeFade, preCombatSnapshot: null });
    Hooks.callAll(HOOKS.STATE_CHANGED);
  }

  /* -------------------------------------------- */
  /*  Core Diff & Sync                            */
  /* -------------------------------------------- */

  static async applyState(
    primaryId,
    layerIds = [],
    { fadeMs = DEFAULT_FADE_MS, preCombatSnapshot = null, trackSetStateOverride = null } = {}
  ) {
    const defaultFade = Math.max(0, Math.round(Number(fadeMs ?? DEFAULT_FADE_MS) || 0));
    const nextTrackSetState = {};

    const activeIds = [primaryId, ...layerIds].filter(Boolean);
    const soundscapes = activeIds
      .map(id => AudioManagerStore.getSoundscape(id))
      .filter(Boolean);

    /** @type {Map<string, { volume: number, fadeMs: number }>} */
    const desiredPlaylists = new Map();
    /** @type {Map<string, Map<string, { volume: number, repeat: boolean, fadeMs: number }>>} */
    const desiredSounds = new Map();

    const addDesiredSound = (playlistId, soundId, spec) => {
      if (!desiredSounds.has(playlistId)) desiredSounds.set(playlistId, new Map());
      desiredSounds.get(playlistId).set(soundId, spec);
    };

    for (const sc of soundscapes) {
      const scFade = Math.max(0, Math.round(Number(sc.fadeMs ?? defaultFade) || 0));
      for (const item of sc.items ?? []) {
        if (item.type === "playlist") {
          const playlist = game.playlists.get(item.playlistId);
          if (!playlist) continue;
          desiredPlaylists.set(playlist.id, {
            volume: Math.clamp(Number(item.volume ?? 0.8), 0, 1),
            fadeMs: scFade
          });
        } else if (item.type === "sound") {
          const playlist = game.playlists.get(item.playlistId);
          if (!playlist?.sounds.get(item.soundId)) continue;
          addDesiredSound(playlist.id, item.soundId, {
            volume: Math.clamp(Number(item.volume ?? 0.8), 0, 1),
            repeat: Boolean(item.repeat ?? true),
            fadeMs: scFade
          });
        } else if (item.type === "trackset") {
          const trackSet = this.#resolveTrackSet(item);
          if (!trackSet) continue;
          const stateKey = item.trackSetId || item.id;
          const validTracks = (trackSet.tracks ?? []).filter(t => game.playlists.get(t.playlistId)?.sounds.get(t.soundId));
          if (validTracks.length === 0) continue;

          // 1. Respect explicit trackSetStateOverride (e.g. from advanceTrackSetForSound)
          let chosen = null;
          let chosenIdx = 0;

          if (trackSetStateOverride?.[stateKey]) {
            const ov = trackSetStateOverride[stateKey];
            const idx = validTracks.findIndex(t => t.playlistId === ov.playlistId && t.soundId === ov.soundId);
            if (idx >= 0) {
              chosen = validTracks[idx];
              chosenIdx = idx;
            }
          }

          // 2. Smart continuity: if a track from this Track Set is already playing, keep it going!
          if (!chosen) {
            const playingIdx = validTracks.findIndex(
              t => game.playlists.get(t.playlistId)?.sounds.get(t.soundId)?.playing
            );
            if (playingIdx >= 0) {
              chosen = validTracks[playingIdx];
              chosenIdx = playingIdx;
            }
          }

          // 3. Otherwise pick initial track according to shuffle/sequential mode
          if (!chosen) {
            if (trackSet.mode === "shuffle") {
              chosenIdx = Math.floor(Math.random() * validTracks.length);
            } else {
              chosenIdx = 0;
            }
            chosen = validTracks[chosenIdx];
          }

          nextTrackSetState[stateKey] = {
            playlistId: chosen.playlistId,
            soundId: chosen.soundId,
            index: chosenIdx
          };

          addDesiredSound(chosen.playlistId, chosen.soundId, {
            volume: Math.clamp(Number(item.volume ?? 0.7), 0, 1),
            // Loop natively if there's only 1 track; otherwise let _onSoundEnd advance the Track Set
            repeat: validTracks.length === 1,
            fadeMs: scFade
          });
        }
      }
    }

    const playlistIdsToProcess = new Set([
      ...desiredPlaylists.keys(),
      ...desiredSounds.keys(),
      ...game.playlists.filter(p => p.playing).map(p => p.id)
    ]);

    const updatePromises = [];

    for (const playlistId of playlistIdsToProcess) {
      const playlist = game.playlists.get(playlistId);
      if (!playlist || playlist.sounds.size === 0) continue;

      const wholeSpec = desiredPlaylists.get(playlistId);
      const soundSpecs = desiredSounds.get(playlistId);

      // Case A: Fade out & stop
      if (!wholeSpec && (!soundSpecs || soundSpecs.size === 0)) {
        if (playlist.playing) {
          const sounds = playlist.sounds
            .filter(s => s.playing)
            .map(s => ({ _id: s.id, playing: false, pausedTime: null, fade: defaultFade }));
          updatePromises.push(playlist.update({ playing: false, sounds }));
        }
        continue;
      }

      // Case B: Whole playlist desired
      if (wholeSpec) {
        const targetPlayingIds = new Set();
        const alreadyPlaying = playlist.sounds.filter(s => s.playing);
        if (alreadyPlaying.length > 0) {
          for (const s of alreadyPlaying) targetPlayingIds.add(s.id);
        } else {
          const modes = CONST.PLAYLIST_MODES;
          if (playlist.mode === modes.SIMULTANEOUS) {
            for (const s of playlist.sounds) targetPlayingIds.add(s.id);
          } else {
            const paused = playlist.sounds.find(s => s.pausedTime);
            const firstId = paused?.id ?? playlist.playbackOrder[0] ?? playlist.sounds.contents[0]?.id;
            if (firstId) targetPlayingIds.add(firstId);
          }
        }

        if (soundSpecs) {
          for (const soundId of soundSpecs.keys()) targetPlayingIds.add(soundId);
        }

        const sounds = [];
        for (const s of playlist.sounds) {
          const explicit = soundSpecs?.get(s.id);
          const shouldPlay = targetPlayingIds.has(s.id);
          if (shouldPlay) {
            const patch = {
              _id: s.id,
              playing: true,
              volume: explicit ? explicit.volume : wholeSpec.volume,
              fade: explicit ? explicit.fadeMs : wholeSpec.fadeMs
            };
            if (explicit) patch.repeat = explicit.repeat;
            sounds.push(patch);
          } else if (s.playing) {
            sounds.push({ _id: s.id, playing: false, pausedTime: null, fade: defaultFade });
          } else if (s.volume !== wholeSpec.volume || s.fade !== wholeSpec.fadeMs) {
            // Keep subsequent tracks in sequential/shuffle playlists aligned with the soundscape volume & fade
            sounds.push({ _id: s.id, volume: wholeSpec.volume, fade: wholeSpec.fadeMs });
          }
        }

        updatePromises.push(playlist.update({ playing: targetPlayingIds.size > 0, sounds }));
        continue;
      }

      // Case C: Only specific individual tracks / Track Set selections in this playlist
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
        } else if (s.playing) {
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
      primaryId: primaryId ?? null,
      layerIds: layerIds.filter(id => id && id !== primaryId),
      preCombatSnapshot,
      trackSetState: nextTrackSetState
    });
  }

  /* -------------------------------------------- */
  /*  Local Soundscape Preview (GM-only)          */
  /* -------------------------------------------- */

  static get isPreviewingSoundscape() {
    return this.#previewActive;
  }

  /**
   * Start a local-only preview of a draft soundscape so the GM can balance
   * track/playlist/trackset volumes without broadcasting to players.
   * Locally ducks any currently playing live tracks and restores them on stop.
   * @param {object} draftSoundscape
   */
  static startSoundscapePreview(draftSoundscape) {
    // Advance token so any in-flight Sound#load() from a prior preview won't start playing
    const token = ++this.#previewToken;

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
  static stopSoundscapePreview() {
    if (!this.#previewActive) return;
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
   * Return metadata for all currently playing or queued SFX stinger tracks.
   */
  static getActiveStingers() {
    const list = [];
    for (const entry of this.#activeStingers.values()) {
      list.push({
        id: entry.id,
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
          playlistName: tsMatch ? `${tsMatch.trackSet.name} (${playlist.name})` : playlist.name,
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

  static setTrackVolume(playlistId, soundId, volume) {
    const sound = game.playlists.get(playlistId)?.sounds.get(soundId);
    if (!sound) return;
    const clamped = Math.clamp(Number(volume), 0, 1);
    const key = `${playlistId}:${soundId}`;
    if (clamped > 0) this.#preMuteVolumes.set(key, clamped);
    // Apply immediate local fade for responsive dragging, matching Foundry's PlaylistDirectory
    sound.sound?.fade(clamped, { duration: 100 });
    sound.debounceVolume(clamped);
  }

  static async toggleTrackMute(playlistId, soundId) {
    const sound = game.playlists.get(playlistId)?.sounds.get(soundId);
    if (!sound) return;
    const key = `${playlistId}:${soundId}`;
    if (sound.volume > 0) {
      this.#preMuteVolumes.set(key, sound.volume);
      await sound.update({ volume: 0 });
    } else {
      const restore = this.#preMuteVolumes.get(key) ?? 0.5;
      await sound.update({ volume: restore });
    }
  }

  static async stopTrack(playlistId, soundId) {
    const playlist = game.playlists.get(playlistId);
    const sound = playlist?.sounds.get(soundId);
    if (!playlist || !sound) return;
    await playlist.stopSound(sound);
  }
}
