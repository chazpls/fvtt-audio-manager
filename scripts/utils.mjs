/**
 * Shared UI and audio utility helpers for Foundry Audio Manager.
 */

/**
 * Build a sorted, filtered list of Foundry Playlists and their PlaylistSounds
 * for library pickers across the manager and editor windows.
 * @param {string} [query=""]
 * @param {object} [options]
 * @param {boolean} [options.includeEmptyPlaylists=false]  Include matching playlists even if 0 sounds match
 * @returns {Array<{ id: string, name: string, sounds: Array<{ id: string, name: string }> }>}
 */
export function buildAudioLibrary(query = "", { includeEmptyPlaylists = false } = {}) {
  const q = String(query || "").trim().toLowerCase();
  const playlists = [];

  for (const pl of game.playlists.contents.sort((a, b) => a.name.localeCompare(b.name))) {
    const plMatches = !q || pl.name.toLowerCase().includes(q);
    const sounds = pl.sounds.contents
      .filter(s => plMatches || s.name.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(s => ({ id: s.id, name: s.name }));

    if (sounds.length > 0 || (includeEmptyPlaylists && plMatches)) {
      playlists.push({ id: pl.id, name: pl.name, sounds });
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
