/**
 * Shared UI and audio utility helpers for Foundry Audio Manager.
 */

import { ICON_CHOICES } from "./constants.mjs";

const DURATION_CACHE_KEY = "fam.trackDurationCache.v1";
/** @type {Map<string, number|null>} path -> duration in seconds (null if unreadable) */
const durationCache = new Map();
/** @type {Set<string>} */
const pendingProbes = new Set();
let cacheLoaded = false;

function loadDurationCache() {
  if (cacheLoaded) return;
  cacheLoaded = true;
  try {
    const raw = globalThis.localStorage?.getItem(DURATION_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === "number" && Number.isFinite(v)) durationCache.set(k, v);
      }
    }
  } catch {
    // Ignore storage errors
  }
}

let saveCacheTimer = null;
function scheduleSaveDurationCache() {
  if (saveCacheTimer) return;
  saveCacheTimer = setTimeout(() => {
    saveCacheTimer = null;
    try {
      const obj = {};
      for (const [k, v] of durationCache.entries()) {
        if (typeof v === "number" && Number.isFinite(v)) obj[k] = v;
      }
      globalThis.localStorage?.setItem(DURATION_CACHE_KEY, JSON.stringify(obj));
    } catch {
      // Ignore quota/storage errors
    }
  }, 500);
}

/**
 * Return cached or live Foundry Sound duration in seconds for a PlaylistSound, or null if unknown.
 * @param {PlaylistSound} sound
 * @returns {number|null}
 */
export function getCachedTrackDuration(sound) {
  loadDurationCache();
  const liveDur = sound?.sound?.duration;
  if (typeof liveDur === "number" && Number.isFinite(liveDur) && liveDur > 0) {
    if (sound.path && !durationCache.has(sound.path)) {
      durationCache.set(sound.path, liveDur);
      scheduleSaveDurationCache();
    }
    return liveDur;
  }
  const path = sound?.path;
  if (!path) return null;
  return durationCache.has(path) ? durationCache.get(path) : null;
}

/**
 * Format seconds as M:SS (e.g. 12 -> "0:12", 75 -> "1:15").
 * @param {number|null} sec
 * @returns {string}
 */
export function formatDuration(sec) {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec < 0) return "";
  const total = Math.round(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${String(rem).padStart(2, "0")}`;
}

function probeSinglePath(path) {
  return new Promise(resolve => {
    const audio = new Audio();
    audio.preload = "metadata";
    let settled = false;
    const finish = val => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      audio.onloadedmetadata = null;
      audio.onerror = null;
      audio.src = "";
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), 5000);
    audio.onloadedmetadata = () => {
      const d = Number(audio.duration);
      finish(Number.isFinite(d) && d > 0 ? d : null);
    };
    audio.onerror = () => finish(null);
    audio.src = path;
  });
}

/**
 * Lazily probe audio metadata headers for any Foundry PlaylistSounds whose duration
 * is not yet cached, invoking `onBatchComplete` when new durations become available.
 * @param {() => void} [onBatchComplete]
 * @returns {boolean} True if probing is currently active
 */
export function probeMissingTrackDurations(onBatchComplete) {
  loadDurationCache();
  const toProbe = [];
  for (const pl of game.playlists.contents) {
    for (const snd of pl.sounds.contents) {
      const path = snd.path;
      if (!path || durationCache.has(path) || pendingProbes.has(path)) continue;
      if (typeof snd.sound?.duration === "number" && Number.isFinite(snd.sound.duration)) {
        durationCache.set(path, snd.sound.duration);
        continue;
      }
      pendingProbes.add(path);
      toProbe.push(path);
    }
  }

  if (toProbe.length === 0) return pendingProbes.size > 0;

  const CONCURRENCY = 6;
  let index = 0;
  let updated = 0;

  const worker = async () => {
    while (index < toProbe.length) {
      const path = toProbe[index++];
      const dur = await probeSinglePath(path);
      durationCache.set(path, dur);
      pendingProbes.delete(path);
      if (dur !== null) {
        updated++;
        scheduleSaveDurationCache();
      }
    }
  };

  const workers = Array.from({ length: Math.min(CONCURRENCY, toProbe.length) }, () => worker());
  Promise.all(workers).then(() => {
    if (updated > 0 && typeof onBatchComplete === "function") {
      onBatchComplete();
    }
  });

  return true;
}

/**
 * Build a human-readable folder breadcrumb (e.g. "Chapter 1 / Tavern") for a Foundry Playlist.
 * @param {Playlist} playlist
 * @returns {string}
 */
export function getPlaylistFolderPath(playlist) {
  const parts = [];
  let folder = playlist?.folder ?? null;
  let guard = 0;
  while (folder && guard < 10) {
    if (folder.name) parts.unshift(folder.name);
    folder = folder.folder ?? null;
    guard++;
  }
  return parts.join(" / ");
}

/**
 * Build a sorted, filtered list of Foundry Playlists and their PlaylistSounds
 * for library pickers across the manager and editor windows.
 * @param {string} [query=""]
 * @param {object} [options]
 * @param {boolean} [options.includeEmptyPlaylists=false]  Include matching playlists even if 0 sounds match
 * @param {number|null} [options.maxDurationSec=null]      When set, hide tracks whose known duration exceeds this limit
 * @param {Set<string>|null} [options.addedPlaylists=null] Playlist IDs already added
 * @param {Set<string>|null} [options.addedSounds=null]    `${playlistId}:${soundId}` keys already added
 * @returns {Array<{ id: string, name: string, folderPath: string, isAdded: boolean, isOpen: boolean, sounds: Array<{ id: string, name: string, isAdded: boolean, durationLabel: string }> }>}
 */
export function buildAudioLibrary(
  query = "",
  {
    includeEmptyPlaylists = false,
    maxDurationSec = null,
    addedPlaylists = null,
    addedSounds = null,
    previewKey = null
  } = {}
) {
  loadDurationCache();
  const q = String(query || "").trim().toLowerCase();
  const playlists = [];

  const sorted = game.playlists.contents
    .map(pl => ({ pl, folderPath: getPlaylistFolderPath(pl) }))
    .sort((a, b) => {
      const fa = a.folderPath.toLowerCase();
      const fb = b.folderPath.toLowerCase();
      if (fa !== fb) return fa.localeCompare(fb);
      return a.pl.name.localeCompare(b.pl.name);
    });

  for (const { pl, folderPath } of sorted) {
    const plMatches = !q
      || pl.name.toLowerCase().includes(q)
      || folderPath.toLowerCase().includes(q);
    const sounds = pl.sounds.contents
      .filter(s => {
        if (!plMatches && !s.name.toLowerCase().includes(q)) return false;
        if (maxDurationSec !== null) {
          const dur = getCachedTrackDuration(s);
          if (dur !== null && dur > maxDurationSec) return false;
        }
        return true;
      })
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(s => {
        const dur = getCachedTrackDuration(s);
        return {
          id: s.id,
          name: s.name,
          isAdded: Boolean(addedSounds?.has(`${pl.id}:${s.id}`)),
          isPreviewing: previewKey === `${pl.id}:${s.id}`,
          durationLabel: formatDuration(dur)
        };
      });

    if (sounds.length > 0 || (includeEmptyPlaylists && plMatches && maxDurationSec === null)) {
      playlists.push({
        id: pl.id,
        name: pl.name,
        folderPath,
        folderLabel: pl.folder?.name ?? "",
        isAdded: Boolean(addedPlaylists?.has(pl.id)),
        isOpen: Boolean(q),
        sounds
      });
    }
  }

  return playlists;
}

/**
 * Convert a linear audio gain value [0, 1] into a slider input position [0, 1]
 * using Foundry's logarithmic volume curve.
 * @param {number} volume
 * @returns {number}
 */
export function volumeToSlider(volume) {
  const clamped = Math.clamp(Number(volume ?? 0), 0, 1);
  return Math.clamp(foundry.audio.AudioHelper.volumeToInput(clamped), 0, 1);
}

/**
 * Convert a slider input position [0, 1] into a linear audio gain value [0, 1]
 * using Foundry's logarithmic volume curve.
 * @param {number|string} value
 * @returns {number}
 */
export function sliderToVolume(value) {
  const clamped = Math.clamp(Number(value ?? 0), 0, 1);
  return Math.clamp(foundry.audio.AudioHelper.inputToVolume(clamped), 0, 1);
}

/**
 * Convert a linear audio gain value [0, 1] into a display percentage (0–100)
 * matching Foundry's native volume slider readout.
 * @param {number} volume
 * @returns {number}
 */
export function volumeToPercent(volume) {
  return Math.round(volumeToSlider(volume) * 100);
}

/**
 * Suggest a matching Font Awesome icon class from ICON_CHOICES based on keywords
 * in a sound effect's name (whole-word matches prioritized over substring matches).
 * @param {string} name
 * @returns {string|null}
 */
export function suggestIconForName(name) {
  const clean = String(name || "").toLowerCase().replace(/[_-]+/g, " ").trim();
  if (!clean) return null;
  const words = new Set(clean.split(/[^a-z0-9]+/).filter(Boolean));

  // Pass 1: exact whole-word match
  for (const choice of ICON_CHOICES) {
    for (const kw of choice.keywords ?? []) {
      if (words.has(kw)) return choice.value;
    }
  }
  // Pass 2: substring match (e.g. "haunting" -> "haunt", "fireball" -> "fire")
  for (const choice of ICON_CHOICES) {
    for (const kw of choice.keywords ?? []) {
      if (kw.length >= 4 && clean.includes(kw)) return choice.value;
    }
  }
  return null;
}

/**
 * Attach lightweight tag autocomplete to a tag text input.
 * Only displays suggestions once the user starts typing (`query.length > 0`).
 * Supports ArrowUp/ArrowDown navigation, Tab/Enter selection, and click selection.
 *
 * @param {HTMLInputElement} input
 * @param {object} options
 * @param {() => string[]} options.getAllTags        Returns all known tags
 * @param {() => string[]} [options.getExcludeTags]  Tags already present on the item
 * @param {(tag: string) => void} options.onCommit   Called when a tag is committed
 * @returns {{ getHighlighted: () => string|null, hide: () => void }}
 */
export function attachTagAutocomplete(input, { getAllTags, getExcludeTags = () => [], onCommit }) {
  let menu = null;
  let matches = [];
  let activeIdx = -1;

  const hide = () => {
    if (menu) {
      menu.remove();
      menu = null;
    }
    matches = [];
    activeIdx = -1;
  };

  const positionMenu = () => {
    if (!menu) return;
    const rect = input.getBoundingClientRect();
    menu.style.left = `${rect.left}px`;
    menu.style.top = `${rect.bottom + 3}px`;
    menu.style.minWidth = `${Math.max(130, rect.width)}px`;
  };

  const renderMenu = () => {
    const raw = input.value.trim().replace(/^#/, "").toLowerCase();
    if (!raw) {
      hide();
      return;
    }

    const excluded = new Set(getExcludeTags());
    const all = getAllTags().filter(t => !excluded.has(t) && t.includes(raw));
    all.sort((a, b) => {
      const aPre = a.startsWith(raw) ? 0 : 1;
      const bPre = b.startsWith(raw) ? 0 : 1;
      if (aPre !== bPre) return aPre - bPre;
      return a.localeCompare(b);
    });
    matches = all.slice(0, 7);

    if (matches.length === 0) {
      hide();
      return;
    }

    if (activeIdx >= matches.length) activeIdx = 0;

    if (!menu) {
      menu = document.createElement("div");
      menu.className = "fam-tag-autocomplete";
      document.body.appendChild(menu);
    }

    menu.innerHTML = matches.map((tag, idx) => `
      <button type="button" class="fam-tag-ac-opt ${idx === activeIdx ? "is-active" : ""}" data-tag="${foundry.utils.escapeHTML(tag)}">
        #${foundry.utils.escapeHTML(tag)}
      </button>
    `).join("");

    for (const btn of menu.querySelectorAll(".fam-tag-ac-opt")) {
      btn.addEventListener("mousedown", ev => {
        ev.preventDefault();
        const picked = btn.dataset.tag;
        hide();
        if (picked) onCommit(picked);
      });
    }

    positionMenu();
  };

  input.addEventListener("input", () => {
    activeIdx = 0;
    renderMenu();
  });

  input.addEventListener("keydown", ev => {
    if (!menu || matches.length === 0) return;
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      activeIdx = (activeIdx + 1) % matches.length;
      renderMenu();
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      activeIdx = (activeIdx - 1 + matches.length) % matches.length;
      renderMenu();
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      hide();
    }
  });

  input.addEventListener("blur", () => {
    // Allow mousedown on menu option to run before removing
    setTimeout(hide, 0);
  });

  return {
    getHighlighted: () => (activeIdx >= 0 && activeIdx < matches.length ? matches[activeIdx] : null),
    hide
  };
}
