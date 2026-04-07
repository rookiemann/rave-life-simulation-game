/**
 * LLM Asset Generator — dynamically spawns 90s-authentic assets into the economy.
 *
 * Instead of a static catalog of 78 items, uses the LLM to generate unique,
 * contextual assets based on:
 *   - Player's ring level (street hustler vs. kingpin)
 *   - City culture (Miami flashy vs. Detroit gritty)
 *   - Asset category requested
 *   - Existing assets (avoid duplicates)
 *
 * Called by the buy_asset action when the player purchases — generates a unique
 * asset name/description instead of always picking "Pickup Truck".
 *
 * Falls back to static catalog if LLM unavailable.
 */

import { ASSET_TEMPLATES, type AssetTemplate, type RingGate, type AssetTemplateCategory, meetsRingGate } from '../config/asset-catalog.js';
import type { City } from '../config/cities.js';

import { chatCompletion } from '../services/llm-client.js';
import { getCreativeParams } from '../config/providers.js';

// ════════════════════════════════════════════════════════════
// CITY FLAVOR — cultural context for LLM generation
// ════════════════════════════════════════════════════════════

const CITY_ASSET_FLAVOR: Record<City, string> = {
  miami: 'Miami Vice era. Flashy, tropical, Cuban/Latin influenced. Pastels, convertibles, gold, beachfront.',
  new_york: 'NYC 90s hip-hop/hustle. Timbs, fitted caps, brownstones, bodegas, fly gear. East coast flash.',
  los_angeles: 'LA lowrider culture, West Coast rap era. Custom cars, Daytons, Dickies, palm trees, Sunset Strip.',
  chicago: 'Chi-town grit. South Side hustle, cold weather gear, muscle cars, project life. Kanye-era roots.',
  houston: 'H-Town Screwed & Chopped era. Slabs, candy paint, swangers, grills, trunk rattling bass.',
  detroit: 'Motor City grind. Abandoned factories, muscle cars, Carhartt, underground techno scene.',
  amsterdam: 'European rave culture. Smart shops, canal houses, designer European fashion, techno gear.',
  medellin: 'Colombian cartel era. Haciendas, gold everything, tropical luxury, narco aesthetic.',
  tijuana: 'Border town hustle. Custom trucks, cowboy boots, narcocorrido style, desert swagger.',
};

// ════════════════════════════════════════════════════════════
// RING-SPECIFIC GENERATION PROMPTS
// ════════════════════════════════════════════════════════════

const RING_CONTEXT: Record<RingGate, string> = {
  street: 'Street-level hustler. Budget items, starter flex. $100-$12,000 range. Used, basic, but shows you\'re in the game.',
  city: 'City player. Mid-tier luxury, name brands, nicer rides. $5,000-$75,000. You\'re established, people notice you.',
  faction: 'Major player. Serious luxury, exotic cars, real estate, fine jewelry. $20,000-$200,000. You run this city.',
  cross_faction: 'Cross-city kingpin. Ultra-luxury, collections, compounds, supercars. $50,000-$2,000,000. You\'re feared everywhere.',
  source: 'Source-level. Private planes, islands, estates, art vaults. $500,000+. Untouchable wealth.',
};

// ════════════════════════════════════════════════════════════
// CATEGORY EXAMPLES — guide LLM generation
// ════════════════════════════════════════════════════════════

const CATEGORY_EXAMPLES: Record<AssetTemplateCategory, string> = {
  vehicle: 'Cars, trucks, motorcycles, boats, custom rides. 90s models: Impala, Caprice, Acura Legend, Nissan 300ZX, Bronco, etc.',
  status_item: 'Jewelry, watches, clothing, sneakers, grills, chains, furs, designer pieces, custom beepers/pagers. 90s brands: FUBU, Karl Kani, Cross Colours, Versace, Coogi. Beepers were THE flex — gold-plated Motorola, SkyTel satellite pagers, custom crystal beepers.',
  real_estate: 'Apartments, condos, houses, warehouses, commercial property. Where you live and stash.',
  communication: 'Brick phones, car phones, satellite phones, encrypted radios, burner phones. 90s commo tech — functional, not flashy.',
  luxury: 'Home upgrades, entertainment systems, hot tubs, pool tables. The good life.',
  equipment: 'Tools of the trade: scales, safes, scanners, lab equipment, surveillance.',
  investment: 'Businesses for laundering: laundromats, car washes, corner stores, restaurants.',
};

// ════════════════════════════════════════════════════════════
// LLM ASSET GENERATION
// ════════════════════════════════════════════════════════════

interface GeneratedAsset {
  name: string;
  subtype: string;
  description: string;
}

// In-memory cache of recently generated assets to avoid duplicates (capped at 200)
const generatedCache = new Set<string>();
const MAX_CACHE_SIZE = 200;

function addToCache(name: string): void {
  if (generatedCache.size >= MAX_CACHE_SIZE) {
    // Evict oldest entry (first item in Set insertion order)
    const first = generatedCache.values().next().value;
    if (first) generatedCache.delete(first);
  }
  generatedCache.add(name);
}

/**
 * Generate a unique asset name using the LLM.
 * Returns a generated name, or falls back to a random static template name.
 */
export async function generateAssetName(
  category: AssetTemplateCategory,
  ring: RingGate,
  city: City,
  existingAssets: string[] = [],
): Promise<GeneratedAsset> {
  try {
    const cityFlavor = CITY_ASSET_FLAVOR[city] ?? 'American 90s street culture.';
    const ringCtx = RING_CONTEXT[ring] ?? RING_CONTEXT.street;
    const catExamples = CATEGORY_EXAMPLES[category] ?? '';
    const avoid = [...existingAssets, ...generatedCache].slice(0, 20).join(', ');

    const prompt = `You are a 1990s asset catalog. Generate ONE unique ${category} item a ${ring}-level dealer in ${city.replace(/_/g, ' ')} would buy.
${ringCtx}
City: ${cityFlavor}
Examples: ${catExamples}
RULES: 1990s era-appropriate. Real product that existed. 2-5 word name. Be specific, not generic.${avoid ? ` AVOID: ${avoid}` : ''}
Reply ONLY with: {"name":"<name>","subtype":"<type>"}`;

    const params = getCreativeParams();
    const result = await chatCompletion({
      messages: [{ role: 'user', content: prompt }],
      max_tokens: 40,
      temperature: params.temperature,
      top_p: params.top_p,
      repetition_penalty: params.repetition_penalty,
    }, 8_000);

    if (result.error) throw new Error(result.error);

    const raw = (result.content ?? '').trim();

    // Extract JSON from response
    const jsonMatch = raw.match(/\{[^}]+\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      if (parsed.name && parsed.name.length > 2 && parsed.name.length <= 60) {
        // Clean up: remove quotes, trailing periods
        const cleanName = parsed.name.replace(/^["']|["']$/g, '').replace(/\.$/, '').trim();
        if (cleanName.length > 2) {
          addToCache(cleanName);
          return {
            name: cleanName,
            subtype: parsed.subtype ?? category,
            description: parsed.description ?? '',
          };
        }
      }
    }
  } catch {
    // LLM unavailable or parse failure — fall through to static
  }

  // Fallback: random static template name from catalog
  return pickRandomStaticAsset(category, ring, city);
}

/**
 * Pick a random asset from the static catalog as fallback.
 */
function pickRandomStaticAsset(
  category: AssetTemplateCategory,
  ring: RingGate,
  city: City,
): GeneratedAsset {
  const matching = ASSET_TEMPLATES.filter(t =>
    t.category === category &&
    meetsRingGate(ring, t.ring_gate) &&
    (!t.city_filter || t.city_filter.includes(city))
  );

  if (matching.length === 0) {
    // Broader search: any category at this ring
    const any = ASSET_TEMPLATES.filter(t =>
      meetsRingGate(ring, t.ring_gate) && t.visible &&
      (!t.city_filter || t.city_filter.includes(city))
    );
    if (any.length > 0) {
      const pick = any[Math.floor(Math.random() * any.length)];
      return { name: pick.base_name, subtype: pick.subtype, description: '' };
    }
    return { name: 'Gold Chain', subtype: 'jewelry', description: '' };
  }

  const pick = matching[Math.floor(Math.random() * matching.length)];
  return { name: pick.base_name, subtype: pick.subtype, description: '' };
}

/**
 * Get the template for a generated asset, creating a synthetic one if needed.
 * This allows LLM-generated asset names to flow through the existing buy pipeline.
 */
export function getOrCreateTemplate(
  assetName: string,
  category: AssetTemplateCategory,
  ring: RingGate,
  priceRange: [number, number],
): AssetTemplate {
  // Check static catalog first
  const existing = ASSET_TEMPLATES.find(t => t.base_name.toLowerCase() === assetName.toLowerCase());
  if (existing) return existing;

  // Create a synthetic template for the LLM-generated asset
  return {
    base_name: assetName,
    subtype: 'generated',
    category,
    price_range: priceRange,
    ring_gate: ring,
    visible: category !== 'equipment' && category !== 'communication',
    seizable: true,
    utility: category === 'vehicle' ? 'transport' : category === 'investment' ? 'laundering' : 'status',
    depreciation_rate: category === 'vehicle' ? 0.02 : undefined,
    appreciation_rate: category === 'real_estate' ? 0.005 : category === 'investment' ? 0.004 : undefined,
    heat_on_dirty_purchase: priceRange[1] > 50000 ? Math.round(priceRange[1] / 5000) : undefined,
  };
}

/**
 * Clear the generation cache (call between sim runs).
 */
export function clearAssetCache(): void {
  generatedCache.clear();
}
