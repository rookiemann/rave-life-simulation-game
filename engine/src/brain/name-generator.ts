/**
 * LLM Name Generator — generates character names via vLLM.
 *
 * Every spawned character gets their name from the LLM, given rich context
 * about who they are: their traits, city, role, drug focus, background.
 * Falls back to pool-based names if the LLM is unavailable.
 */

import type { PersonaTraits } from './types.js';
import type { AgentType } from '../config/agents.js';
import { pickUniqueName as pickPoolName } from './spawn-name-pools.js';

// ── LLM Config (provider-aware) ──────────────────────────

import { chatCompletion } from '../services/llm-client.js';
import { getNameGenParams } from '../config/providers.js';

// ── City Flavor ──────────────────────────────────────────

const CITY_CULTURE: Record<string, string> = {
  new_york:    'New York City — melting pot of Italian, Dominican, Puerto Rican, Black, Irish, Jewish communities. Boroughs: Brooklyn, Queens, the Bronx, Manhattan, Staten Island. 90s hip-hop culture, Wall Street money, tenement blocks.',
  los_angeles: 'Los Angeles — Mexican-American, Black, Korean, Armenian neighborhoods. Compton, South Central, East LA, Hollywood, the Valley. Lowriders, gang culture, movie industry money.',
  miami:       'Miami — Cuban exile community dominates, Haitian, Colombian, Venezuelan, wealthy retirees. South Beach nightlife, Latin flavor, cocaine cowboys legacy, Art Deco.',
  chicago:     'Chicago — Polish, Italian, Mexican, Black communities. South Side, West Side, Loop. Deep dish and deep roots. Organized crime history, blue-collar pride.',
  houston:     'Houston — Texan culture meets Mexican border influence, Vietnamese community, oil money, Third Ward, sprawling suburbs, Southern hospitality hiding hard streets.',
  detroit:     'Detroit — majority Black city, Arab-American Dearborn, old auto industry families, 8 Mile divide, Motown legacy, urban decay meeting fierce community pride.',
  amsterdam:   'Amsterdam — Dutch, Surinamese, Moroccan, Turkish, Indonesian communities. Red light district, coffee shops, canal houses, liberal drug policy, European rave scene epicenter.',
  medellin:    'Medellín — Colombian city, post-Escobar era, paisas (Antioquian culture), Catholic, emerging from cartel shadow, communas, entrepreneurial street culture.',
  tijuana:     'Tijuana — Mexican border city, mix of local Tijuanenses and migrants from all over Mexico, border crossing hustle, maquiladoras, cartel presence, vibrant street food culture.',
};

// ── Character Role Descriptions ──────────────────────────

const ROLE_CONTEXT: Record<string, string> = {
  ai_dealer:          'a drug dealer, street hustler, someone in the 1990s underground drug trade',
  companion:          'a right-hand partner to a drug dealer, loyal enforcer/advisor, trusted associate',
  cop:                'a law enforcement officer, narcotics detective or beat cop',
  snitch:             'a street informant who sells information to cops, plays both sides',
  crime_boss:         'a crime boss, powerful, controls venues, collects tribute, runs the organization',
  girlfriend:         'a woman involved with a drug dealer — could be from the club scene, streets, or society',
  lawyer:             'a criminal defense lawyer who represents drug dealers',
  supplier:           'a drug supplier, connection in the supply chain, moves product wholesale',
  family:             'a family member of someone in the drug trade — parent, sibling, cousin, grandparent',
  crew_member:        'a street-level worker — muscle, runner, lookout, money handler, or fixer',
  hitman:             'a contract killer, professional assassin for hire',
  chemical_supplier:  'a chemical precursor supplier, runs a lab or chemical business as a front',
  corrupt_vet:        'a veterinarian who diverts ketamine, has medical knowledge but gambling debts',
  corrupt_doctor:     'a doctor who writes fraudulent prescriptions, charming but living in fear',
};

// ── Trait Description for Prompt ─────────────────────────

function describeTraitsForNaming(traits: PersonaTraits): string {
  const lines: string[] = [];

  if (traits.bravery >= 70) lines.push('fearless, bold');
  else if (traits.bravery <= 30) lines.push('cautious, risk-averse');

  if (traits.hotHeadedness >= 70) lines.push('volatile, explosive temper');
  else if (traits.hotHeadedness <= 25) lines.push('cool-headed, patient');

  if (traits.ambitionLevel >= 70) lines.push('highly ambitious, empire-builder');
  else if (traits.ambitionLevel <= 30) lines.push('modest ambitions, content with small operation');

  if (traits.loyalty >= 75) lines.push('fiercely loyal');
  else if (traits.loyalty <= 25) lines.push('self-serving, unreliable');

  if (traits.paranoia >= 70) lines.push('deeply suspicious, trusts no one');
  else if (traits.paranoia <= 25) lines.push('trusting, open');

  if (traits.sociability >= 70) lines.push('social butterfly, networker');
  else if (traits.sociability <= 25) lines.push('loner, keeps to themselves');

  if (traits.fearFactor >= 70) lines.push('nervous, fearful');
  else if (traits.fearFactor <= 25) lines.push('reckless, no fear');

  if (traits.curiosity >= 70) lines.push('curious, always exploring');
  if (traits.loveForTravel >= 70) lines.push('nomadic, always moving');
  if (traits.spontaneity >= 70) lines.push('impulsive, unpredictable');
  else if (traits.spontaneity <= 25) lines.push('methodical, calculated');

  return lines.join('; ');
}

// ── Name Generation Prompt ───────────────────────────────

function buildNamePrompt(
  characterType: AgentType | 'ai_dealer',
  city: string,
  traits: PersonaTraits,
  drugFocus?: string,
  extra?: { girlfriendArchetype?: string; crewRole?: string; sourceLevel?: number },
  usedNames?: Set<string>,
): string {
  const role = ROLE_CONTEXT[characterType] ?? 'a character in the 1990s drug trade';
  const culture = CITY_CULTURE[city] ?? `${city} — a city with its own character`;
  const traitDesc = describeTraitsForNaming(traits);

  let specifics = '';
  if (drugFocus) {
    specifics += `\nDrug focus: ${drugFocus}`;
  }
  if (extra?.girlfriendArchetype) {
    const archDescs: Record<string, string> = {
      stripper: 'works the clubs, dancer',
      socialite: 'high-society, money circles',
      biz_daughter: 'father owns businesses, street smart',
      overseas: 'foreign connections, exotic background',
      scene_girl: 'rave scene regular, PLUR culture',
      survivor: 'grew up hard on the streets, ride or die',
    };
    specifics += `\nArchetype: ${archDescs[extra.girlfriendArchetype] ?? extra.girlfriendArchetype}`;
  }
  if (extra?.crewRole) {
    specifics += `\nRole: ${extra.crewRole}`;
  }
  if (extra?.sourceLevel) {
    const levels = { 1: 'street-level connect', 2: 'mid-level supplier', 3: 'wholesale distributor/importer' };
    specifics += `\nSupply level: ${levels[extra.sourceLevel as 1|2|3] ?? `level ${extra.sourceLevel}`}`;
  }

  return `You are a creative writer for a 1990s crime simulation game set in the real underground drug culture.

Generate a name for ${role} operating in this city:

CITY: ${culture}

CHARACTER PERSONALITY: ${traitDesc}
${specifics}

RULES:
- The name must feel authentic to the city's culture and ethnic mix
- Street names/nicknames are common (e.g. "Slim", "Ghost", "La Flaca", "Big Pete")
- Some characters use real first names, some use nicknames, some use both (e.g. 'Marcus "Money" Davis')
- The name should hint at personality — a volatile hothead has a different name than a calm methodical operator
- Cops use rank + surname (e.g. "Det. Kowalski", "Sgt. Ramirez")
- Lawyers use professional names (e.g. "David Stern", "Elena Reyes")
- Family members use familiar names (e.g. "Mama Rosa", "Uncle Pete", "Cousin Tina")
- Doctors/vets use "Dr." prefix
- DO NOT use names of real famous people
- Keep it short — max 3 words
- This is the 1990s, names should feel period-appropriate
- Be CREATIVE and UNIQUE — avoid generic first names like Carlos, Juan, Mike
- Names should be 2-3 words, like 'Marcus Money Davis' or 'La Flaca' or 'Big Pete'. Single generic words like 'Jazz' or 'Chill' are NOT acceptable for dealers.
- Street nicknames must be specific and evocative, not vague single words${usedNames && usedNames.size > 0 ? `\n- ALREADY TAKEN (do NOT use these): ${[...usedNames].slice(-50).join(', ')}` : ''}

Respond with ONLY the name, nothing else. No quotes, no explanation, just the name.`;
}

// ── LLM Call ─────────────────────────────────────────────

async function callLLMForName(prompt: string): Promise<string | null> {
  try {
    const params = getNameGenParams();
    const result = await chatCompletion({
      messages: [{ role: 'user', content: prompt }],
      max_tokens: params.max_tokens,
      temperature: params.temperature,
      top_p: params.top_p,
      repetition_penalty: params.repetition_penalty,
    }, 10_000);

    if (result.error) return null;

    const raw = (result.content ?? '').trim();

    // Clean up: remove quotes, markdown, formatting artifacts
    let name = raw
      .replace(/^["']|["']$/g, '')      // strip surrounding quotes
      .replace(/\*+/g, '')              // strip markdown bold/italic (**name** → name)
      .replace(/[""]/g, '"')            // normalize smart quotes
      .replace(/^"+|"+$/g, '')          // strip remaining outer quotes
      .replace(/"+/g, ' ')             // mid-name quotes → space (Boiler" Vasquez → Boiler Vasquez)
      .replace(/`+/g, '')              // strip backticks
      .replace(/#+/g, '')              // strip markdown headers
      .replace(/\.$/, '')                // strip trailing period
      .split('\n')[0]                    // first line only
      .replace(/\s+/g, ' ')            // collapse multiple spaces
      .trim();

    // Reject if too long (LLM went off-script) or empty
    if (!name || name.length > 40 || name.split(' ').length > 4) return null;

    // Reject if it contains obvious non-name content or prompt leaks
    if (/\b(the name|here is|i would|character|drug|dealer|operating|generate|respond|personality|city|rules)\b/i.test(name)) return null;

    // Reject multi-word trait description leaks (exact phrases from prompt)
    if (/\b(risk-averse|empire-builder|self-serving|trusts no one|no fear|cool-headed|fiercely loyal|modest ambitions|keeps to themselves|social butterfly)\b/i.test(name)) return null;

    // Reject if name IS a trait word alone (but allow as part of a real name)
    // "Methodical" alone = bad, "Patience Cruz" = fine
    if (/^(methodical|calculated|cautious|volatile|explosive|ambitious|unreliable|suspicious|impulsive|unpredictable|fearless|patient|reckless)$/i.test(name.trim())) return null;

    // Reject if it contains commas or colons (prompt formatting, not names)
    if (/[,:]/.test(name)) return null;

    // Reject single-word names that are too short or too generic
    const words = name.split(/[\s\-]+/);
    if (words.length === 1 && name.length < 4) return null;

    // Reject known generic single words the LLM loves to repeat
    const GENERIC_SINGLES = new Set([
      'jazz', 'chill', 'ghost', 'slim', 'ice', 'ace', 'blaze', 'smoke',
      'blade', 'flash', 'shade', 'vibe', 'flow', 'zen', 'rex', 'max',
    ]);
    if (words.length === 1 && GENERIC_SINGLES.has(name.toLowerCase())) return null;

    return name;
  } catch {
    return null;
  }
}

// ════════════════════════════════════════════════════════════
// PUBLIC API
// ════════════════════════════════════════════════════════════

export interface NameGeneratorOptions {
  drugFocus?: string;
  girlfriendArchetype?: string;
  crewRole?: string;
  sourceLevel?: number;
}

/**
 * Generate a unique character name via LLM.
 * Falls back to pool-based name if LLM is unavailable or returns garbage.
 *
 * @param characterType - The character type
 * @param city - City they operate in
 * @param traits - Their personality traits (used to flavor the name)
 * @param usedNames - Set of names already in use (for uniqueness)
 * @param options - Extra context (drug focus, archetype, role, etc.)
 * @returns A unique name string
 */
export async function generateName(
  characterType: AgentType | 'ai_dealer',
  city: string,
  traits: PersonaTraits,
  usedNames: Set<string>,
  options: NameGeneratorOptions = {},
): Promise<string> {
  const maxRetries = characterType === 'ai_dealer' ? 5 : 3;

  // Build case-insensitive lookup + first-word set for fuzzy duplicate detection
  const usedNamesLower = new Set<string>();
  const usedFirstWords = new Set<string>();
  for (const existing of usedNames) {
    usedNamesLower.add(existing.toLowerCase());
    const firstWord = existing.split(/[\s\-]+/)[0].toLowerCase();
    if (firstWord.length >= 3) usedFirstWords.add(firstWord);
  }

  // Try LLM up to maxRetries times (may collide with existing names)
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const prompt = buildNamePrompt(characterType, city, traits, options.drugFocus, options, usedNames);
    const name = await callLLMForName(prompt);

    // Case-insensitive exact match check
    if (!name || usedNamesLower.has(name.toLowerCase())) continue;

    // Fuzzy duplicate check: reject if the first word matches any existing name's first word
    // (prevents "Jazz" + "Jazz-ellectro" style duplicates)
    const candidateFirst = name.split(/[\s\-]+/)[0].toLowerCase();
    if (candidateFirst.length >= 3 && usedFirstWords.has(candidateFirst)) continue;

    return name;
  }

  // Fallback to pool-based name
  return pickPoolName(characterType, usedNames);
}

/**
 * Generate multiple unique names in batch (for seeding).
 * Makes parallel LLM calls for efficiency.
 */
export async function generateNameBatch(
  characterType: AgentType | 'ai_dealer',
  city: string,
  traitsArray: PersonaTraits[],
  usedNames: Set<string>,
  options: NameGeneratorOptions = {},
): Promise<string[]> {
  const names: string[] = [];

  // Run in batches of 5 to avoid overwhelming vLLM during seed
  const BATCH_SIZE = 5;
  for (let i = 0; i < traitsArray.length; i += BATCH_SIZE) {
    const batch = traitsArray.slice(i, i + BATCH_SIZE);
    const promises = batch.map(traits =>
      generateName(characterType, city, traits, usedNames, options),
    );
    const results = await Promise.all(promises);

    for (const name of results) {
      names.push(name);
      usedNames.add(name);
    }
  }

  return names;
}
