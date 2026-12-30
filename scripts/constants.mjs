export const MODULE_ID = "foundry-audio-manager";
export const SOCKET_NAME = `module.${MODULE_ID}`;

export const SOCKET_EVENTS = {
  STINGER_PLAY: "stingerPlay",
  STINGER_VOLUME: "stingerVolume",
  STINGER_STOP: "stingerStop",
  STINGER_STOP_ALL: "stingerStopAll"
};

export const SETTINGS = {
  CATEGORIES: "categories",
  TRACK_SETS: "trackSets",
  SOUNDSCAPES: "soundscapes",
  STINGERS: "stingers",
  TRIGGERS: "triggers",
  RUNTIME_STATE: "runtimeState"
};

export const HOOKS = {
  DATA_CHANGED: `${MODULE_ID}.dataChanged`,
  STATE_CHANGED: `${MODULE_ID}.stateChanged`
};

export const DEFAULT_CATEGORIES = [
  { id: "cat_locations", name: "Locations", icon: "fa-solid fa-compass", color: "#3b82f6", sort: 10 },
  { id: "cat_combat", name: "Combat", icon: "fa-solid fa-swords", color: "#ef4444", sort: 20 },
  { id: "cat_weather", name: "Weather", icon: "fa-solid fa-cloud-rain", color: "#06b6d4", sort: 30 },
  { id: "cat_events", name: "Events", icon: "fa-solid fa-wand-magic-sparkles", color: "#a855f7", sort: 40 }
];

export const DEFAULT_TRIGGERS = {
  scenes: {},
  combat: {
    enabled: false,
    soundscapeId: "",
    mode: "override",
    restoreOnEnd: true
  }
};

export const DEFAULT_RUNTIME_STATE = {
  primaryId: null,
  layerIds: [],
  preCombatSnapshot: null,
  trackSetState: {}
};

export const DEFAULT_FADE_MS = 1500;

/** Curated Font Awesome icons for Categories and SFX Stingers */
export const ICON_CHOICES = [
  { value: "fa-solid fa-bolt", label: "Lightning / Bolt" },
  { value: "fa-solid fa-swords", label: "Combat / Swords" },
  { value: "fa-solid fa-shield", label: "Shield" },
  { value: "fa-solid fa-skull", label: "Skull / Danger" },
  { value: "fa-solid fa-dragon", label: "Dragon / Monster" },
  { value: "fa-solid fa-fire", label: "Fire / Campfire" },
  { value: "fa-solid fa-explosion", label: "Explosion" },
  { value: "fa-solid fa-wand-magic-sparkles", label: "Magic / Spell" },
  { value: "fa-solid fa-cloud-rain", label: "Rain / Storm" },
  { value: "fa-solid fa-wind", label: "Wind" },
  { value: "fa-solid fa-snowflake", label: "Snow / Ice" },
  { value: "fa-solid fa-water", label: "Water / Ocean" },
  { value: "fa-solid fa-tree", label: "Forest / Nature" },
  { value: "fa-solid fa-mountain", label: "Mountain / Cave" },
  { value: "fa-solid fa-dungeon", label: "Dungeon" },
  { value: "fa-solid fa-fort", label: "Castle / City" },
  { value: "fa-solid fa-beer-mug-empty", label: "Tavern" },
  { value: "fa-solid fa-compass", label: "Exploration / Travel" },
  { value: "fa-solid fa-door-open", label: "Door" },
  { value: "fa-solid fa-bell", label: "Bell / Chime" },
  { value: "fa-solid fa-drum", label: "Drum / Horn" },
  { value: "fa-solid fa-music", label: "Music" },
  { value: "fa-solid fa-volume-high", label: "Sound / SFX" },
  { value: "fa-solid fa-crow", label: "Creature / Bird" },
  { value: "fa-solid fa-ghost", label: "Ghost / Spooky" },
  { value: "fa-solid fa-moon", label: "Night / Moon" },
  { value: "fa-solid fa-sun", label: "Day / Sun" },
  { value: "fa-solid fa-crown", label: "Royalty / Boss" },
  { value: "fa-solid fa-coins", label: "Treasure / Coins" },
  { value: "fa-solid fa-footprints", label: "Footsteps" },
  { value: "fa-solid fa-heart-pulse", label: "Heartbeat / Suspense" },
  { value: "fa-solid fa-folder", label: "Folder" }
];
