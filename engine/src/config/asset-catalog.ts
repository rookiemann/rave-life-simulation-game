/**
 * Asset Catalog — template-based procedural asset engine.
 *
 * Replaces the 28-item static ASSETS catalog with ~200+ items.
 * Ring-gated, city-filtered, 90s-authentic.
 */

import type { City } from './cities.js';

// ════════════════════════════════════════════════════════════
// TYPES
// ════════════════════════════════════════════════════════════

export type RingGate = 'street' | 'city' | 'faction' | 'cross_faction' | 'source';
export type AssetTemplateCategory = 'communication' | 'vehicle' | 'real_estate' | 'status_item' | 'luxury' | 'investment' | 'equipment';

export interface AssetTemplate {
  base_name: string;
  subtype: string;
  category: AssetTemplateCategory;
  price_range: [number, number]; // [min, max] — resolved at purchase time
  ring_gate: RingGate;
  city_filter?: City[];          // only available in these cities (undefined = all)
  visible: boolean;
  seizable: boolean;
  utility: string;
  weekly_maintenance?: number;
  heat_on_dirty_purchase?: number;
  appreciation_rate?: number;    // % per week (positive = gains value)
  depreciation_rate?: number;    // % per week (positive = loses value)
  variations?: Array<{ suffix: string; price_mult: number }>; // procedural expansion
}

// ════════════════════════════════════════════════════════════
// CITY PRICE MULTIPLIERS
// ════════════════════════════════════════════════════════════

export const CITY_ASSET_MULTIPLIERS: Record<City, Partial<Record<AssetTemplateCategory, number>>> = {
  new_york:    { real_estate: 1.3, vehicle: 1.1, status_item: 1.1 },
  los_angeles: { real_estate: 1.3, vehicle: 1.15, status_item: 1.1 },
  miami:       { real_estate: 1.1, vehicle: 0.9 },
  chicago:     { real_estate: 0.9, vehicle: 1.0 },
  houston:     { real_estate: 0.8, vehicle: 0.95 },
  detroit:     { real_estate: 0.5, vehicle: 0.8 },
  amsterdam:   { real_estate: 1.0, vehicle: 1.1 },
  medellin:    { real_estate: 0.4, vehicle: 0.5, status_item: 0.6, luxury: 0.5 },
  tijuana:     { real_estate: 0.4, vehicle: 0.5, status_item: 0.6, luxury: 0.5 },
};

// Coastal cities for boat availability
const COASTAL_CITIES: City[] = ['miami', 'new_york', 'los_angeles', 'amsterdam', 'medellin', 'houston'];
const US_CITIES: City[] = ['miami', 'new_york', 'los_angeles', 'chicago', 'houston', 'detroit'];

// ════════════════════════════════════════════════════════════
// ASSET TEMPLATES — organized by category
// ════════════════════════════════════════════════════════════

export const ASSET_TEMPLATES: AssetTemplate[] = [
  // ── COMMUNICATION ──────────────────────────────────────
  { base_name: 'Burner Phones', subtype: 'phone', category: 'communication', price_range: [300, 700], ring_gate: 'street', visible: false, seizable: false, utility: 'communication' },
  { base_name: 'Brick Phone', subtype: 'phone', category: 'communication', price_range: [1000, 3000], ring_gate: 'city', visible: false, seizable: true, utility: 'communication' },
  { base_name: 'Car Phone', subtype: 'phone', category: 'communication', price_range: [2000, 5000], ring_gate: 'city', visible: false, seizable: true, utility: 'communication' },
  { base_name: 'Satellite Phone', subtype: 'phone', category: 'communication', price_range: [8000, 15000], ring_gate: 'faction', visible: false, seizable: true, utility: 'communication' },
  { base_name: 'Encrypted Radio Set', subtype: 'radio', category: 'communication', price_range: [12000, 25000], ring_gate: 'cross_faction', visible: false, seizable: true, utility: 'communication' },

  // ── VEHICLES — Beaters (cheapest, unreliable) ─────────
  { base_name: 'Rusty Sedan', subtype: 'car', category: 'vehicle', price_range: [1500, 1500], ring_gate: 'street', visible: true, seizable: true, utility: 'transport', depreciation_rate: 0.05 },
  { base_name: 'Beat-up Hatchback', subtype: 'car', category: 'vehicle', price_range: [2000, 2000], ring_gate: 'street', visible: true, seizable: true, utility: 'transport', depreciation_rate: 0.04 },
  { base_name: 'Old Van', subtype: 'van', category: 'vehicle', price_range: [2500, 2500], ring_gate: 'street', visible: true, seizable: true, utility: 'transport', depreciation_rate: 0.04 },
  { base_name: 'Used Pickup', subtype: 'truck', category: 'vehicle', price_range: [3000, 3000], ring_gate: 'street', visible: true, seizable: true, utility: 'transport', depreciation_rate: 0.04 },

  // ── VEHICLES — Street Ring ─────────────────────────────
  { base_name: 'Used Car', subtype: 'car', category: 'vehicle', price_range: [3000, 8000], ring_gate: 'street', visible: true, seizable: true, utility: 'transport', depreciation_rate: 0.03 },
  { base_name: 'Motorcycle', subtype: 'motorcycle', category: 'vehicle', price_range: [2500, 7000], ring_gate: 'street', visible: true, seizable: true, utility: 'transport', depreciation_rate: 0.02 },
  { base_name: 'Pickup Truck', subtype: 'truck', category: 'vehicle', price_range: [5000, 12000], ring_gate: 'street', visible: true, seizable: true, utility: 'transport', depreciation_rate: 0.02 },

  // ── VEHICLES — City Ring ───────────────────────────────
  { base_name: 'Honda Civic', subtype: 'car', category: 'vehicle', price_range: [12000, 18000], ring_gate: 'city', visible: true, seizable: true, utility: 'transport', depreciation_rate: 0.02, heat_on_dirty_purchase: 2 },
  { base_name: 'BMW 3 Series', subtype: 'car', category: 'vehicle', price_range: [25000, 35000], ring_gate: 'city', visible: true, seizable: true, utility: 'transport', depreciation_rate: 0.03, heat_on_dirty_purchase: 4 },
  { base_name: 'BMW 5 Series', subtype: 'car', category: 'vehicle', price_range: [40000, 50000], ring_gate: 'city', visible: true, seizable: true, utility: 'transport', depreciation_rate: 0.03, heat_on_dirty_purchase: 5 },
  { base_name: 'Mercedes S-Class', subtype: 'car', category: 'vehicle', price_range: [55000, 75000], ring_gate: 'city', visible: true, seizable: true, utility: 'transport', depreciation_rate: 0.03, heat_on_dirty_purchase: 7 },
  { base_name: 'Jeep Grand Cherokee', subtype: 'suv', category: 'vehicle', price_range: [28000, 40000], ring_gate: 'city', visible: true, seizable: true, utility: 'transport', depreciation_rate: 0.02, heat_on_dirty_purchase: 3 },
  { base_name: 'Lincoln Town Car', subtype: 'car', category: 'vehicle', price_range: [30000, 45000], ring_gate: 'city', visible: true, seizable: true, utility: 'transport', depreciation_rate: 0.03, heat_on_dirty_purchase: 4 },

  // ── VEHICLES — Faction Ring ────────────────────────────
  { base_name: 'Porsche 911 Turbo', subtype: 'car', category: 'vehicle', price_range: [95000, 125000], ring_gate: 'faction', visible: true, seizable: true, utility: 'transport', depreciation_rate: 0.02, heat_on_dirty_purchase: 12 },
  { base_name: 'Ferrari 348', subtype: 'car', category: 'vehicle', price_range: [110000, 150000], ring_gate: 'faction', visible: true, seizable: true, utility: 'transport', depreciation_rate: 0.01, heat_on_dirty_purchase: 15 },
  { base_name: 'Corvette ZR-1', subtype: 'car', category: 'vehicle', price_range: [60000, 80000], ring_gate: 'faction', visible: true, seizable: true, utility: 'transport', depreciation_rate: 0.02, heat_on_dirty_purchase: 8 },
  { base_name: 'Range Rover', subtype: 'suv', category: 'vehicle', price_range: [55000, 75000], ring_gate: 'faction', visible: true, seizable: true, utility: 'transport', depreciation_rate: 0.02, heat_on_dirty_purchase: 7 },
  { base_name: 'Speedboat', subtype: 'boat', category: 'vehicle', price_range: [50000, 150000], ring_gate: 'faction', city_filter: COASTAL_CITIES, visible: true, seizable: true, utility: 'smuggling', weekly_maintenance: 200, depreciation_rate: 0.02, heat_on_dirty_purchase: 10 },

  // ── VEHICLES — Cross-Faction Ring ──────────────────────
  { base_name: 'Lamborghini Diablo', subtype: 'car', category: 'vehicle', price_range: [220000, 280000], ring_gate: 'cross_faction', visible: true, seizable: true, utility: 'transport', depreciation_rate: 0.01, heat_on_dirty_purchase: 25 },
  { base_name: 'Porsche 959', subtype: 'car', category: 'vehicle', price_range: [200000, 300000], ring_gate: 'cross_faction', visible: true, seizable: true, utility: 'transport', depreciation_rate: 0.005, heat_on_dirty_purchase: 22 },
  { base_name: 'Ferrari Testarossa', subtype: 'car', category: 'vehicle', price_range: [150000, 220000], ring_gate: 'cross_faction', visible: true, seizable: true, utility: 'transport', depreciation_rate: 0.01, heat_on_dirty_purchase: 20 },
  { base_name: 'Yacht', subtype: 'yacht', category: 'vehicle', price_range: [400000, 650000], ring_gate: 'cross_faction', city_filter: COASTAL_CITIES, visible: true, seizable: true, utility: 'connection_unlock', weekly_maintenance: 1500, depreciation_rate: 0.01, heat_on_dirty_purchase: 40 },
  { base_name: 'Cigarette Boat', subtype: 'boat', category: 'vehicle', price_range: [150000, 300000], ring_gate: 'cross_faction', city_filter: COASTAL_CITIES, visible: true, seizable: true, utility: 'smuggling', weekly_maintenance: 400, depreciation_rate: 0.015, heat_on_dirty_purchase: 15 },
  { base_name: 'Custom Lowrider', subtype: 'car', category: 'vehicle', price_range: [80000, 150000], ring_gate: 'cross_faction', city_filter: [...US_CITIES], visible: true, seizable: true, utility: 'status', depreciation_rate: 0.005, heat_on_dirty_purchase: 10 },

  // ── VEHICLES — Source Ring ─────────────────────────────
  { base_name: 'Private Plane', subtype: 'aircraft', category: 'vehicle', price_range: [800000, 1500000], ring_gate: 'source', visible: true, seizable: true, utility: 'smuggling', weekly_maintenance: 3000, depreciation_rate: 0.01, heat_on_dirty_purchase: 60 },
  { base_name: 'Armored SUV', subtype: 'suv', category: 'vehicle', price_range: [180000, 350000], ring_gate: 'source', visible: true, seizable: true, utility: 'transport', weekly_maintenance: 500, depreciation_rate: 0.02, heat_on_dirty_purchase: 30 },

  // ── REAL ESTATE — City Ring ────────────────────────────
  { base_name: 'Apartment', subtype: 'apartment', category: 'real_estate', price_range: [80000, 300000], ring_gate: 'city', visible: true, seizable: true, utility: 'storage', appreciation_rate: 0.005, weekly_maintenance: 50 },
  { base_name: 'Condo', subtype: 'condo', category: 'real_estate', price_range: [150000, 450000], ring_gate: 'city', visible: true, seizable: true, utility: 'storage', appreciation_rate: 0.007, weekly_maintenance: 100 },

  // ── REAL ESTATE — Faction Ring ─────────────────────────
  { base_name: 'House', subtype: 'house', category: 'real_estate', price_range: [200000, 600000], ring_gate: 'faction', visible: true, seizable: true, utility: 'storage', appreciation_rate: 0.008, weekly_maintenance: 150 },
  { base_name: 'Duplex', subtype: 'duplex', category: 'real_estate', price_range: [300000, 700000], ring_gate: 'faction', visible: true, seizable: true, utility: 'storage', appreciation_rate: 0.01, weekly_maintenance: 200 },
  { base_name: 'Warehouse', subtype: 'warehouse', category: 'real_estate', price_range: [150000, 400000], ring_gate: 'faction', visible: false, seizable: true, utility: 'storage', appreciation_rate: 0.003 },

  // ── REAL ESTATE — Cross-Faction Ring ───────────────────
  { base_name: 'Luxury Home', subtype: 'house', category: 'real_estate', price_range: [500000, 2000000], ring_gate: 'cross_faction', visible: true, seizable: true, utility: 'storage', appreciation_rate: 0.01, weekly_maintenance: 300, heat_on_dirty_purchase: 30 },
  { base_name: 'Waterfront Property', subtype: 'house', category: 'real_estate', price_range: [800000, 2500000], ring_gate: 'cross_faction', city_filter: COASTAL_CITIES, visible: true, seizable: true, utility: 'connection_unlock', appreciation_rate: 0.015, weekly_maintenance: 500, heat_on_dirty_purchase: 40 },
  { base_name: 'Penthouse Condo', subtype: 'condo', category: 'real_estate', price_range: [600000, 1800000], ring_gate: 'cross_faction', city_filter: US_CITIES, visible: true, seizable: true, utility: 'status', appreciation_rate: 0.012, weekly_maintenance: 400, heat_on_dirty_purchase: 35 },

  // ── REAL ESTATE — Source Ring ──────────────────────────
  { base_name: 'Estate', subtype: 'estate', category: 'real_estate', price_range: [2000000, 5000000], ring_gate: 'source', visible: true, seizable: true, utility: 'connection_unlock', appreciation_rate: 0.02, weekly_maintenance: 1000, heat_on_dirty_purchase: 50 },
  { base_name: 'Compound', subtype: 'compound', category: 'real_estate', price_range: [3000000, 8000000], ring_gate: 'source', visible: true, seizable: true, utility: 'storage', appreciation_rate: 0.015, weekly_maintenance: 2000, heat_on_dirty_purchase: 60 },
  { base_name: 'Island Retreat', subtype: 'island', category: 'real_estate', price_range: [5000000, 15000000], ring_gate: 'source', city_filter: COASTAL_CITIES, visible: true, seizable: true, utility: 'connection_unlock', appreciation_rate: 0.02, weekly_maintenance: 5000, heat_on_dirty_purchase: 70 },

  // ── STATUS ITEMS — Street Ring ─────────────────────────
  { base_name: 'Gold Chain', subtype: 'jewelry', category: 'status_item', price_range: [1500, 4000], ring_gate: 'street', visible: true, seizable: true, utility: 'status' },
  { base_name: 'Starter Watch', subtype: 'watch', category: 'status_item', price_range: [500, 2000], ring_gate: 'street', visible: true, seizable: true, utility: 'status' },
  { base_name: 'Leather Jacket', subtype: 'clothing', category: 'status_item', price_range: [300, 800], ring_gate: 'street', visible: true, seizable: false, utility: 'status' },
  { base_name: 'Jordans', subtype: 'sneakers', category: 'status_item', price_range: [150, 500], ring_gate: 'street', visible: true, seizable: false, utility: 'status' },
  { base_name: 'Gold Teeth', subtype: 'jewelry', category: 'status_item', price_range: [800, 2500], ring_gate: 'street', visible: true, seizable: false, utility: 'status' },
  { base_name: 'Beeper', subtype: 'beeper', category: 'status_item', price_range: [150, 250], ring_gate: 'street', visible: true, seizable: false, utility: 'status' },
  { base_name: 'Custom Beeper', subtype: 'beeper', category: 'status_item', price_range: [400, 1200], ring_gate: 'street', visible: true, seizable: false, utility: 'status' },

  // ── STATUS ITEMS — City Ring ───────────────────────────
  { base_name: 'Rolex Submariner', subtype: 'watch', category: 'status_item', price_range: [6000, 10000], ring_gate: 'city', visible: true, seizable: true, utility: 'status' },
  { base_name: 'Designer Suit', subtype: 'clothing', category: 'status_item', price_range: [2000, 5000], ring_gate: 'city', visible: true, seizable: false, utility: 'status' },
  { base_name: 'Versace Shades', subtype: 'accessory', category: 'status_item', price_range: [500, 1500], ring_gate: 'city', visible: true, seizable: false, utility: 'status' },
  { base_name: 'Diamond Studs', subtype: 'jewelry', category: 'status_item', price_range: [3000, 8000], ring_gate: 'city', visible: true, seizable: true, utility: 'status' },
  { base_name: 'Gucci Belt', subtype: 'accessory', category: 'status_item', price_range: [400, 1200], ring_gate: 'city', visible: true, seizable: false, utility: 'status' },
  { base_name: 'Motorola Gold Beeper', subtype: 'beeper', category: 'status_item', price_range: [2000, 5000], ring_gate: 'city', visible: true, seizable: false, utility: 'status' },

  // ── STATUS ITEMS — Faction Ring ────────────────────────
  { base_name: 'Diamond Pinky Ring', subtype: 'jewelry', category: 'status_item', price_range: [10000, 25000], ring_gate: 'faction', visible: true, seizable: true, utility: 'status' },
  { base_name: 'SkyTel Satellite Beeper', subtype: 'beeper', category: 'status_item', price_range: [8000, 18000], ring_gate: 'faction', visible: true, seizable: false, utility: 'status' },
  { base_name: 'Fur Coat', subtype: 'clothing', category: 'status_item', price_range: [15000, 40000], ring_gate: 'faction', visible: true, seizable: true, utility: 'status' },
  { base_name: 'Art Piece', subtype: 'art', category: 'status_item', price_range: [25000, 100000], ring_gate: 'faction', visible: true, seizable: true, utility: 'status', appreciation_rate: 0.01 },
  { base_name: 'Rolex Day-Date', subtype: 'watch', category: 'status_item', price_range: [28000, 45000], ring_gate: 'faction', visible: true, seizable: true, utility: 'status' },
  { base_name: 'Custom Grill', subtype: 'jewelry', category: 'status_item', price_range: [5000, 20000], ring_gate: 'faction', visible: true, seizable: false, utility: 'status' },

  // ── STATUS ITEMS — Cross-Faction Ring ──────────────────
  { base_name: 'Patek Philippe', subtype: 'watch', category: 'status_item', price_range: [60000, 150000], ring_gate: 'cross_faction', visible: true, seizable: true, utility: 'status' },
  { base_name: 'Art Collection', subtype: 'art', category: 'status_item', price_range: [100000, 500000], ring_gate: 'cross_faction', visible: true, seizable: true, utility: 'status', appreciation_rate: 0.015 },
  { base_name: 'Diamond Necklace', subtype: 'jewelry', category: 'status_item', price_range: [50000, 200000], ring_gate: 'cross_faction', visible: true, seizable: true, utility: 'status' },
  { base_name: 'Custom Diamond Grill', subtype: 'jewelry', category: 'status_item', price_range: [30000, 80000], ring_gate: 'cross_faction', visible: true, seizable: false, utility: 'status' },
  { base_name: 'Chinchilla Coat', subtype: 'clothing', category: 'status_item', price_range: [40000, 120000], ring_gate: 'cross_faction', visible: true, seizable: true, utility: 'status' },

  // ── LUXURY — Faction Ring ──────────────────────────────
  { base_name: 'Hot Tub', subtype: 'home_upgrade', category: 'luxury', price_range: [5000, 15000], ring_gate: 'faction', visible: false, seizable: false, utility: 'status' },
  { base_name: 'Home Theater', subtype: 'home_upgrade', category: 'luxury', price_range: [8000, 25000], ring_gate: 'faction', visible: false, seizable: false, utility: 'status' },
  { base_name: 'Custom Sound System', subtype: 'home_upgrade', category: 'luxury', price_range: [3000, 10000], ring_gate: 'faction', visible: false, seizable: false, utility: 'status' },

  // ── LUXURY — Cross-Faction Ring ────────────────────────
  { base_name: 'Swimming Pool', subtype: 'home_upgrade', category: 'luxury', price_range: [25000, 75000], ring_gate: 'cross_faction', visible: true, seizable: false, utility: 'status', weekly_maintenance: 100 },
  { base_name: 'Tennis Court', subtype: 'home_upgrade', category: 'luxury', price_range: [30000, 60000], ring_gate: 'cross_faction', visible: true, seizable: false, utility: 'status', weekly_maintenance: 75 },
  { base_name: 'Wine Cellar', subtype: 'home_upgrade', category: 'luxury', price_range: [20000, 80000], ring_gate: 'cross_faction', visible: false, seizable: true, utility: 'status', appreciation_rate: 0.008 },

  // ── LUXURY — Source Ring ───────────────────────────────
  { base_name: 'Helicopter Pad', subtype: 'home_upgrade', category: 'luxury', price_range: [100000, 250000], ring_gate: 'source', visible: true, seizable: false, utility: 'transport', weekly_maintenance: 500 },

  // ── EQUIPMENT — Street Ring ────────────────────────────
  { base_name: 'Pager Codes Book', subtype: 'tool', category: 'equipment', price_range: [50, 200], ring_gate: 'street', visible: false, seizable: false, utility: 'communication' },
  { base_name: 'Digital Scale', subtype: 'tool', category: 'equipment', price_range: [100, 300], ring_gate: 'street', visible: false, seizable: true, utility: 'equipment' },
  { base_name: 'Lockbox', subtype: 'storage', category: 'equipment', price_range: [200, 600], ring_gate: 'street', visible: false, seizable: true, utility: 'storage' },

  // ── EQUIPMENT — City Ring ──────────────────────────────
  { base_name: 'Police Scanner', subtype: 'electronics', category: 'equipment', price_range: [500, 1500], ring_gate: 'city', visible: false, seizable: true, utility: 'equipment' },
  { base_name: 'Floor Safe', subtype: 'storage', category: 'equipment', price_range: [2000, 5000], ring_gate: 'city', visible: false, seizable: false, utility: 'storage' },
  { base_name: 'Counterfeit Detector', subtype: 'tool', category: 'equipment', price_range: [300, 800], ring_gate: 'city', visible: false, seizable: true, utility: 'equipment' },

  // ── EQUIPMENT — Faction Ring ───────────────────────────
  { base_name: 'Stash House Kit', subtype: 'storage', category: 'equipment', price_range: [5000, 15000], ring_gate: 'faction', visible: false, seizable: true, utility: 'storage' },
  { base_name: 'Money Counter', subtype: 'tool', category: 'equipment', price_range: [2000, 5000], ring_gate: 'faction', visible: false, seizable: true, utility: 'equipment' },
  { base_name: 'Surveillance Kit', subtype: 'electronics', category: 'equipment', price_range: [3000, 8000], ring_gate: 'faction', visible: false, seizable: true, utility: 'equipment' },

  // ── EQUIPMENT — Cross-Faction Ring ─────────────────────
  { base_name: 'Lab Equipment', subtype: 'lab', category: 'equipment', price_range: [15000, 50000], ring_gate: 'cross_faction', visible: false, seizable: true, utility: 'production' },
  { base_name: 'Counter-Surveillance', subtype: 'electronics', category: 'equipment', price_range: [10000, 30000], ring_gate: 'cross_faction', visible: false, seizable: true, utility: 'equipment' },

  // ── INVESTMENT — Faction Ring ──────────────────────────
  { base_name: 'Laundromat', subtype: 'business', category: 'investment', price_range: [50000, 120000], ring_gate: 'faction', visible: true, seizable: true, utility: 'laundering', appreciation_rate: 0.005, weekly_maintenance: 200 },
  { base_name: 'Car Wash', subtype: 'business', category: 'investment', price_range: [60000, 150000], ring_gate: 'faction', visible: true, seizable: true, utility: 'laundering', appreciation_rate: 0.005, weekly_maintenance: 250 },
  { base_name: 'Corner Store', subtype: 'business', category: 'investment', price_range: [40000, 100000], ring_gate: 'faction', visible: true, seizable: true, utility: 'laundering', appreciation_rate: 0.004, weekly_maintenance: 150 },

  // ── INVESTMENT — Cross-Faction Ring ────────────────────
  { base_name: 'Strip Mall', subtype: 'business', category: 'investment', price_range: [250000, 600000], ring_gate: 'cross_faction', visible: true, seizable: true, utility: 'laundering', appreciation_rate: 0.008, weekly_maintenance: 500, heat_on_dirty_purchase: 20 },
  { base_name: 'Apartment Complex', subtype: 'business', category: 'investment', price_range: [400000, 1000000], ring_gate: 'cross_faction', visible: true, seizable: true, utility: 'laundering', appreciation_rate: 0.01, weekly_maintenance: 800, heat_on_dirty_purchase: 25 },
  { base_name: 'Used Car Lot', subtype: 'business', category: 'investment', price_range: [150000, 350000], ring_gate: 'cross_faction', visible: true, seizable: true, utility: 'laundering', appreciation_rate: 0.006, weekly_maintenance: 400, heat_on_dirty_purchase: 15 },

  // ── INVESTMENT — Source Ring ───────────────────────────
  { base_name: 'Commercial Building', subtype: 'business', category: 'investment', price_range: [1000000, 3000000], ring_gate: 'source', visible: true, seizable: true, utility: 'laundering', appreciation_rate: 0.012, weekly_maintenance: 2000, heat_on_dirty_purchase: 40 },
  { base_name: 'Hotel', subtype: 'business', category: 'investment', price_range: [2000000, 5000000], ring_gate: 'source', visible: true, seizable: true, utility: 'laundering', appreciation_rate: 0.015, weekly_maintenance: 3000, heat_on_dirty_purchase: 50 },
];

// ════════════════════════════════════════════════════════════
// RING GATE ORDER (for comparison)
// ════════════════════════════════════════════════════════════

const RING_ORDER: RingGate[] = ['street', 'city', 'faction', 'cross_faction', 'source'];

/**
 * Check if a player's ring level meets or exceeds the required gate.
 */
export function meetsRingGate(playerRing: string, requiredGate: RingGate): boolean {
  const playerIdx = RING_ORDER.indexOf(playerRing as RingGate);
  const gateIdx = RING_ORDER.indexOf(requiredGate);
  if (playerIdx === -1 || gateIdx === -1) return false;
  return playerIdx >= gateIdx;
}

/**
 * Get all assets available to a player at a given ring and city.
 */
export function getAvailableAssets(ring: string, city: City): AssetTemplate[] {
  return ASSET_TEMPLATES.filter(t => {
    if (!meetsRingGate(ring, t.ring_gate)) return false;
    if (t.city_filter && !t.city_filter.includes(city)) return false;
    return true;
  });
}

/**
 * Resolve the purchase price for a template in a specific city.
 */
export function resolveAssetPrice(template: AssetTemplate, city: City): number {
  const [min, max] = template.price_range;
  const basePrice = Math.round(min + Math.random() * (max - min));
  const cityMult = CITY_ASSET_MULTIPLIERS[city]?.[template.category] ?? 1.0;
  return Math.round(basePrice * cityMult);
}

/**
 * Find a template by name (case-insensitive).
 */
export function findTemplate(name: string): AssetTemplate | undefined {
  return ASSET_TEMPLATES.find(t => t.base_name.toLowerCase() === name.toLowerCase());
}

// ════════════════════════════════════════════════════════════
// DEPRECIATION / APPRECIATION RATES
// ════════════════════════════════════════════════════════════

export const DEPRECIATION_CONFIG = {
  condition_decay_per_week: 0.1, // Reduced from 0.5% — slow decay, maintainable with small fee (TODO: add maintenance payment)
  min_condition: 30,             // Raised from 10% — assets retain more value even without maintenance
  condition_resale_factor: 0.8,  // Raised from 0.7 — better resale value
};
