import { MODULE_ID } from "./constants.mjs";
import { AudioManagerStore } from "./store.mjs";

const DRAG_TYPE = "FoundryAudioManager";

const TAB_MACRO_META = {
  soundscapes: {
    labelKey: "FAM.Tabs.Soundscapes",
    img: "icons/svg/sound.svg"
  },
  tracksets: {
    labelKey: "FAM.Tabs.TrackSets",
    img: "icons/svg/book.svg"
  },
  stingers: {
    labelKey: "FAM.Tabs.Stingers",
    img: "icons/svg/lightning.svg"
  },
  automation: {
    labelKey: "FAM.Tabs.Automation",
    img: "icons/svg/clockwork.svg"
  },
  import: {
    labelKey: "FAM.Tabs.Import",
    img: "icons/svg/upgrade.svg"
  }
};

const SUBFOLDER_META = {
  tab: { name: "Panels", color: "#3b82f6" },
  trackset: { name: "Tracklists", color: "#06b6d4" },
  soundscape: { name: "Soundscapes", color: "#22c55e" },
  stinger: { name: "SFX", color: "#f59e0b" }
};

export const MACRO_DRAG_TYPE = DRAG_TYPE;

/**
 * Register the hotbarDrop hook so dragging tabs, soundscapes, or stingers
 * onto the macro bar creates (or reuses) a ready-to-use script macro.
 */
export function registerHotbarDrop() {
  Hooks.on("hotbarDrop", (bar, data, slot) => {
    if (data?.type !== DRAG_TYPE) return;
    if (!game.user.isGM) return false;
    createHotbarMacro(data, slot).catch(err => {
      console.error(`${MODULE_ID} | Failed to create hotbar macro:`, err);
    });
    return false;
  });
}

/**
 * Find or create the "Audio Manager" root Macro folder and the appropriate subfolder
 * ("Panels", "Soundscapes", or "SFX").
 * @param {"tab"|"soundscape"|"stinger"} kind
 * @returns {Promise<Folder|null>}
 */
async function getOrCreateMacroFolder(kind) {
  const rootName = game.i18n.localize("FAM.Title");
  let rootFolder = game.folders.find(f => f.type === "Macro" && !f.folder && f.name === rootName);
  if (!rootFolder) {
    rootFolder = await Folder.create({
      name: rootName,
      type: "Macro",
      color: "#6366f1"
    });
  }

  const subMeta = SUBFOLDER_META[kind];
  if (!subMeta || !rootFolder) return rootFolder ?? null;

  let subFolder = game.folders.find(
    f => f.type === "Macro" && f.folder?.id === rootFolder.id && f.name === subMeta.name
  );
  if (!subFolder) {
    subFolder = await Folder.create({
      name: subMeta.name,
      type: "Macro",
      folder: rootFolder.id,
      color: subMeta.color
    });
  }

  return subFolder;
}

async function createHotbarMacro(data, slot) {
  const spec = buildMacroSpec(data);
  if (!spec) return;

  let macro = game.macros.find(m => m.type === "script" && m.command === spec.command);
  if (!macro) {
    const folder = await getOrCreateMacroFolder(data.kind);
    macro = await Macro.create({
      name: spec.name,
      type: "script",
      img: spec.img,
      folder: folder?.id ?? null,
      command: spec.command,
      flags: { [MODULE_ID]: { kind: data.kind, target: data.id ?? data.tab } }
    });
  }

  if (macro) {
    await game.user.assignHotbarMacro(macro, Number(slot));
  }
}

function buildMacroSpec(data) {
  if (data.kind === "tab") {
    const meta = TAB_MACRO_META[data.tab];
    if (!meta) return null;
    const tabLabel = game.i18n.localize(meta.labelKey);
    return {
      name: `${game.i18n.localize("FAM.Title")}: ${tabLabel}`,
      img: meta.img,
      command: `game.modules.get("${MODULE_ID}")?.api?.open({ tab: ${JSON.stringify(data.tab)}, toggle: true });`
    };
  }

  if (data.kind === "trackset") {
    const ts = AudioManagerStore.getTrackSet(data.id);
    if (!ts) return null;
    return {
      name: `${game.i18n.localize("FAM.Macros.TrackSetPrefix")}: ${ts.name}`,
      img: "icons/svg/sound.svg",
      command: `game.modules.get("${MODULE_ID}")?.api?.playTrackSet(${JSON.stringify(ts.id)});`
    };
  }

  if (data.kind === "soundscape") {
    const sc = AudioManagerStore.getSoundscape(data.id);
    if (!sc) return null;
    return {
      name: `${game.i18n.localize("FAM.Macros.SoundscapePrefix")}: ${sc.name}`,
      img: "icons/svg/sound.svg",
      command: `game.modules.get("${MODULE_ID}")?.api?.playSoundscape(${JSON.stringify(sc.id)});`
    };
  }

  if (data.kind === "stinger") {
    const st = AudioManagerStore.getStinger(data.id);
    if (!st) return null;
    return {
      name: `${game.i18n.localize("FAM.Macros.StingerPrefix")}: ${st.name}`,
      img: "icons/svg/lightning.svg",
      command: `game.modules.get("${MODULE_ID}")?.api?.playStinger(${JSON.stringify(st.id)});`
    };
  }

  return null;
}
