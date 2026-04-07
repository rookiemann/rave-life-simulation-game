/**
 * Unified Name Pool Manager — single source for all character name selection.
 *
 * Consolidates the 4+ separate pickUniqueName() functions that were
 * duplicated across spawners. Each agent type has its own name pool,
 * and this module handles deduplication across all active characters.
 */

import type { AgentType } from '../config/agents.js';
import type { City } from '../config/game.js';

// ════════════════════════════════════════════════════════════
// NAME POOLS BY TYPE
// ════════════════════════════════════════════════════════════

const NAME_POOLS: Record<AgentType, string[]> = {
  cop: [
    'Det. Kowalski', 'Det. Ramirez', 'Det. O\'Brien', 'Det. Patel', 'Det. Yamamoto',
    'Det. Morales', 'Det. Jensen', 'Det. Washington', 'Det. Petrov', 'Det. Li',
    'Sgt. Barnes', 'Sgt. Delgado', 'Sgt. Nowak', 'Sgt. Foster', 'Sgt. Kim',
    'Lt. Crawford', 'Lt. Hernandez', 'Lt. Fischer', 'Lt. Williams', 'Lt. Tanaka',
    'Ofc. Rodriguez', 'Ofc. Murphy', 'Ofc. Santos', 'Ofc. Park', 'Ofc. Brown',
  ],

  snitch: [
    'Whisper', 'Ratface', 'Squeaky', 'Mouse', 'Weasel',
    'Tongue', 'Canary', 'Chatty', 'Leak', 'Birdie',
    'Mole', 'Sneak', 'Spy Eye', 'Tipster', 'Loose Lips',
  ],

  crime_boss: [
    'King', 'Boss', 'Don', 'Duke', 'Baron',
    'Kingpin', 'Czar', 'Big Man', 'Top Dog', 'Chief',
    'Scarface', 'Escobar Jr.', 'The Man', 'Big Shot', 'Heavy',
  ],

  girlfriend: [
    'Destiny', 'Crystal', 'Jade', 'Amber', 'Sapphire',
    'Mercedes', 'Tiffany', 'Diamond', 'Raven', 'Scarlett',
    'Nikki', 'Lexi', 'Giselle', 'Jasmine', 'Luna',
    'Bella', 'Sienna', 'Valentina', 'Coco', 'Stella',
  ],

  lawyer: [
    'Saul Goodman', 'Maurice Levy', 'Tom Hagen', 'Connie Corleone',
    'Jake Berman', 'Victoria Chase', 'Marcus Webb', 'Elena Reyes',
    'David Stone', 'Rachel Kim', 'Tony Lazaro', 'Sandra Walsh',
  ],

  supplier: [
    // Suppliers use the large name pools in config/agents.ts SEEDING data.
    // This pool is a fallback only — the factory prefers SEEDING names.
    'Connect', 'The Source', 'Plug', 'Pipeline', 'Wholesale',
    'Big Fish', 'The Man', 'Supply', 'Import', 'Volume',
  ],

  family: [
    'Mama Rosa', 'Uncle Pete', 'Aunt Clara', 'Cousin Ray', 'Grandma Mae',
    'Papa Joe', 'Sister Maria', 'Brother James', 'Auntie V', 'Uncle Sal',
    'Nana', 'Pop Pop', 'Little Sis', 'Big Bro', 'Cousin Tina',
  ],

  companion: [
    'Shadow', 'Ace', 'Lucky', 'Blaze', 'Frost', 'Dice',
    'Razor', 'Echo', 'Viper', 'Phoenix', 'Storm', 'Cipher',
    'Sparks', 'Jinx', 'Dagger', 'Maverick', 'Ghost', 'Havoc',
    'Ronin', 'Cobalt',
  ],

  crew_member: [
    // Crew uses agent-pool name pools. This is a fallback.
    'Shorty', 'T-Bone', 'Slim', 'Knuckles', 'Quick',
    'Bump', 'Scratch', 'Hustle', 'Grind', 'Stack',
    'Flex', 'Dash', 'Rook', 'Pace', 'Drift',
  ],

  hitman: [
    'The Ghost', 'Silent', 'Reaper', 'Phantom', 'No Face',
    'Cold One', 'Mr. Nobody', 'Eraser', 'Cleaner', 'Zero',
    'The Surgeon', 'Hollow Point', 'Nightshade', 'The Professional', 'Wraith',
  ],

  chemical_supplier: [
    'The Chemist', 'Dr. Beaker', 'Lab Rat', 'Walter', 'Heisenberg Jr.',
    'Professor', 'Test Tube', 'Mercury', 'Sulfur', 'Acid Man',
    'The Cook', 'Flask', 'Reactor', 'Solvent Sam', 'Nitro',
    'Bunsen', 'Litmus', 'Catalyst', 'The Mixer', 'Formula',
  ],

  corrupt_vet: [
    'Doc Hooves', 'The Vet', 'Animal Doc', 'K-Hole Karl', 'Dr. Paws',
    'Horse Doc', 'Needle Nick', 'Stable Hand', 'The Tranquilizer',
    'Barnyard', 'Clipper', 'Saddle', 'Muzzle', 'Hoof',
  ],

  corrupt_doctor: [
    'Dr. Feelgood', 'Doc Mendez', 'Script Writer', 'Pill Mill Pete',
    'Dr. Happy', 'The Pharmacist', 'White Coat', 'Dr. No Questions',
    'Pain Doc', 'Script King', 'Dr. Clipboard', 'Prescription Paul',
    'The Clinic', 'Dr. Cash Only', 'Med Man',
  ],
};

// AI dealer names (player table, not agent table)
const AI_DEALER_NAMES = [
  'Blade', 'Raven', 'Ace', 'Viper', 'Shadow',
  'Blaze', 'Dice', 'Storm', 'Phoenix', 'Crow',
  'Fang', 'Jinx', 'Reaper', 'Thorn', 'Dusk',
  'Haze', 'Onyx', 'Sable', 'Nyx', 'Flint',
];

// ════════════════════════════════════════════════════════════
// UNIFIED NAME PICKER
// ════════════════════════════════════════════════════════════

/**
 * Pick a unique name for a character, avoiding all names in the usedNames set.
 *
 * @param agentType - The type of character
 * @param usedNames - Set of names already in use (across all types in the world)
 * @param isPlayerTable - True for AI dealers (use AI_DEALER_NAMES instead)
 * @returns A unique name string
 */
export function pickUniqueName(
  agentType: AgentType | 'ai_dealer',
  usedNames: Set<string>,
): string {
  const pool = agentType === 'ai_dealer' ? AI_DEALER_NAMES : (NAME_POOLS[agentType] ?? []);

  // Try unused names from the pool first
  for (const name of pool) {
    if (!usedNames.has(name)) return name;
  }

  // All base names taken — append suffix
  for (const name of pool) {
    for (let suffix = 2; suffix <= 20; suffix++) {
      const candidate = `${name}_${suffix}`;
      if (!usedNames.has(candidate)) return candidate;
    }
  }

  // Emergency fallback
  const prefix = agentType === 'ai_dealer' ? 'Dealer' : agentType;
  return `${prefix}_${Math.floor(Math.random() * 9000 + 1000)}`;
}

/**
 * Get the full name pool for a type (for external spawners that
 * maintain their own name pools, e.g. config/agents.ts SEEDING data).
 */
export function getNamePool(agentType: AgentType | 'ai_dealer'): readonly string[] {
  if (agentType === 'ai_dealer') return AI_DEALER_NAMES;
  return NAME_POOLS[agentType] ?? [];
}
