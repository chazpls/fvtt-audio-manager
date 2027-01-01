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
  { id: "cat_music", name: "Music", icon: "fa-solid fa-music", color: "#3b82f6", scope: "soundscape", sort: 10 },
  { id: "cat_ambience", name: "Ambience", icon: "fa-solid fa-tree", color: "#10b981", scope: "soundscape", sort: 20 },
  { id: "cat_weather", name: "Weather", icon: "fa-solid fa-cloud-rain", color: "#06b6d4", scope: "soundscape", sort: 30 },
  { id: "cat_sfx_combat", name: "Combat", icon: "fa-solid fa-swords", color: "#ef4444", scope: "stinger", sort: 40 },
  { id: "cat_sfx_magic", name: "Magic", icon: "fa-solid fa-wand-magic-sparkles", color: "#a855f7", scope: "stinger", sort: 50 },
  { id: "cat_sfx_world", name: "World & Traps", icon: "fa-solid fa-bolt", color: "#f59e0b", scope: "stinger", sort: 60 }
];

export const DEFAULT_TRIGGERS = {
  scenes: {},
  combat: {
    enabled: false,
    items: [],
    soundscapeId: "",
    mode: "override",
    restoreOnEnd: true
  }
};

export const DEFAULT_RUNTIME_STATE = {
  activeTrackSetIds: [],
  activeTrackSetVolumes: {},
  activeSoundscapeId: null,
  primaryId: null,
  layerIds: [],
  preCombatSnapshot: null,
  trackSetState: {}
};

export const DEFAULT_FADE_MS = 1500;

/** Curated Font Awesome icons for Categories and SFX (with auto-suggest keywords) */
export const ICON_CHOICES = [
  { value: "fa-solid fa-bolt", label: "Lightning / Bolt", keywords: ["lightning", "thunder", "bolt", "zap", "shock", "spark", "electric", "static", "jolt"] },
  { value: "fa-solid fa-swords", label: "Combat / Swords", keywords: ["sword", "clash", "blade", "slash", "parry", "dagger", "axe", "spear", "arrow", "bow", "strike", "slice", "stab", "hit", "punch", "slap", "combat", "weapon", "duel", "unsheathe", "draw"] },
  { value: "fa-solid fa-shield", label: "Shield", keywords: ["shield", "block", "deflect", "armor", "clang", "plate", "guard", "ricochet"] },
  { value: "fa-solid fa-skull", label: "Skull / Danger", keywords: ["skull", "death", "die", "undead", "zombie", "skeleton", "bone", "rattle", "groan", "trap", "poison", "acid", "hiss", "danger", "evil", "laugh", "cackle"] },
  { value: "fa-solid fa-dragon", label: "Dragon / Monster", keywords: ["dragon", "roar", "monster", "beast", "growl", "snarl", "bite", "chomp", "claw", "fang", "screech", "bellow", "demon", "ogre", "troll", "goblin", "orc", "boss"] },
  { value: "fa-solid fa-fire", label: "Fire / Campfire", keywords: ["fire", "flame", "burn", "torch", "campfire", "hearth", "blaze", "inferno", "crackle", "ember", "lava", "ignite", "sizzle", "fireball"] },
  { value: "fa-solid fa-explosion", label: "Explosion", keywords: ["explosion", "explode", "boom", "blast", "cannon", "bomb", "crash", "smash", "shatter", "collapse", "quake", "earthquake", "rumble", "impact", "thud", "slam", "gun", "shot", "rifle", "pistol"] },
  { value: "fa-solid fa-wand-magic-sparkles", label: "Magic / Spell", keywords: ["magic", "spell", "cast", "arcane", "mystic", "shimmer", "sparkle", "portal", "teleport", "heal", "cure", "buff", "curse", "hex", "rune", "enchant", "summon", "aura", "mana", "ethereal", "fairy", "fey"] },
  { value: "fa-solid fa-cloud-rain", label: "Rain / Storm", keywords: ["rain", "storm", "downpour", "drizzle", "hail", "puddle"] },
  { value: "fa-solid fa-wind", label: "Wind", keywords: ["wind", "gust", "breeze", "whoosh", "woosh", "swish", "whirlwind", "gale", "air"] },
  { value: "fa-solid fa-snowflake", label: "Snow / Ice", keywords: ["snow", "ice", "frost", "freeze", "frozen", "blizzard", "chill", "icicle", "crystal"] },
  { value: "fa-solid fa-water", label: "Water / Ocean", keywords: ["water", "splash", "wave", "ocean", "sea", "river", "stream", "waterfall", "drip", "drop", "bubble", "swim", "dive", "pour", "slosh"] },
  { value: "fa-solid fa-tree", label: "Forest / Nature", keywords: ["forest", "woods", "tree", "leaf", "leaves", "rustle", "branch", "twig", "snap", "jungle", "swamp", "nature", "cricket", "frog"] },
  { value: "fa-solid fa-mountain", label: "Mountain / Cave", keywords: ["mountain", "cave", "cavern", "rock", "stone", "boulder", "gravel", "pebble", "mine", "dig", "pickaxe", "echo"] },
  { value: "fa-solid fa-dungeon", label: "Dungeon", keywords: ["dungeon", "crypt", "tomb", "cell", "prison", "chain", "chains", "shackle", "lever", "grate", "portcullis", "sewer"] },
  { value: "fa-solid fa-fort", label: "Castle / City", keywords: ["castle", "city", "town", "village", "crowd", "market", "anvil", "forge", "blacksmith", "hammer", "wagon", "cart"] },
  { value: "fa-solid fa-beer-mug-empty", label: "Tavern", keywords: ["tavern", "inn", "pub", "bar", "mug", "drink", "gulp", "glass", "bottle", "cork", "cheer", "toast", "gulp", "potion", "sip"] },
  { value: "fa-solid fa-compass", label: "Exploration / Travel", keywords: ["compass", "travel", "map", "paper", "page", "parchment", "scroll", "book", "quill", "write", "discover", "quest"] },
  { value: "fa-solid fa-door-open", label: "Door", keywords: ["door", "creak", "knock", "gate", "latch", "lock", "unlock", "key", "chest", "hinge", "open", "close", "wooden"] },
  { value: "fa-solid fa-bell", label: "Bell / Chime", keywords: ["bell", "chime", "gong", "toll", "ring", "clock", "tick", "tock", "alarm", "ding", "alert", "ping"] },
  { value: "fa-solid fa-drum", label: "Drum / Horn", keywords: ["drum", "horn", "warhorn", "trumpet", "bugle", "fanfare", "march", "beat", "taiko", "flute", "lute", "harp"] },
  { value: "fa-solid fa-music", label: "Music", keywords: ["music", "chord", "sting", "jingle", "melody", "song", "sing", "choir", "chant", "piano", "violin"] },
  { value: "fa-solid fa-volume-high", label: "Sound / SFX", keywords: ["sfx", "sound", "noise", "beep", "buzz", "click", "pop"] },
  { value: "fa-solid fa-crow", label: "Creature / Bird", keywords: ["bird", "chirp", "crow", "raven", "owl", "hoot", "eagle", "hawk", "wing", "flap", "squawk", "caw", "wolf", "howl", "bark", "dog", "horse", "neigh", "cat", "hiss", "rat", "bat", "insect", "bee", "swarm", "animal", "creature"] },
  { value: "fa-solid fa-ghost", label: "Ghost / Spooky", keywords: ["ghost", "haunt", "wail", "spooky", "specter", "wraith", "spirit", "phantom", "whisper", "eerie", "creepy", "scream", "shriek", "banshee", "moan", "boo"] },
  { value: "fa-solid fa-moon", label: "Night / Moon", keywords: ["night", "moon", "midnight", "dark", "shadow", "sleep", "snore", "yawn"] },
  { value: "fa-solid fa-sun", label: "Day / Sun", keywords: ["day", "sun", "dawn", "morning", "rooster", "radiant", "holy", "divine", "angel", "blessing"] },
  { value: "fa-solid fa-crown", label: "Royalty / Boss", keywords: ["crown", "king", "queen", "royal", "throne", "victory", "triumph", "level", "levelup"] },
  { value: "fa-solid fa-coins", label: "Treasure / Coins", keywords: ["coin", "gold", "silver", "treasure", "loot", "clink", "jingle", "gem", "jewel", "money", "purse", "dice", "roll"] },
  { value: "fa-solid fa-footprints", label: "Footsteps", keywords: ["footstep", "step", "walk", "run", "sprint", "gallop", "hoof", "hooves", "stomp", "sneak", "creep", "boot"] },
  { value: "fa-solid fa-heart-pulse", label: "Heartbeat / Suspense", keywords: ["heart", "heartbeat", "pulse", "thump", "suspense", "tension", "breath", "gasp", "pant", "sigh", "cough", "sneeze"] },
  { value: "fa-solid fa-folder", label: "Folder", keywords: [] }
];
