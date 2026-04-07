/**
 * Venue Expansion Config — 126 named venues, 27 organizations, 10 pill stamps.
 * All data reflects authentic 90s underground culture per city.
 */

import type { City } from './cities.js';
import type { VenueType } from './economy.js';
import type { SpotType } from './world.js';

// ════════════════════════════════════════════════════════════
// VENUE HIERARCHY TEMPLATE
// ════════════════════════════════════════════════════════════

export interface VenueStaffTemplate {
  role: string;
  count: number;
  connection_tier: number;
  shift: 'day' | 'night' | 'all';
  dealing_tolerance: number;
  bribable: boolean;
  intel_quality: number;
}

export const VENUE_HIERARCHY_TEMPLATES: Record<string, VenueStaffTemplate[]> = {
  mega_club: [
    { role: 'venue_owner', count: 1, connection_tier: 5, shift: 'all', dealing_tolerance: 80, bribable: false, intel_quality: 9 },
    { role: 'venue_manager', count: 1, connection_tier: 4, shift: 'night', dealing_tolerance: 70, bribable: true, intel_quality: 7 },
    { role: 'promoter', count: 2, connection_tier: 3, shift: 'night', dealing_tolerance: 90, bribable: true, intel_quality: 6 },
    { role: 'bartender', count: 2, connection_tier: 2, shift: 'night', dealing_tolerance: 60, bribable: true, intel_quality: 5 },
    { role: 'bouncer', count: 2, connection_tier: 1, shift: 'night', dealing_tolerance: 40, bribable: true, intel_quality: 3 },
    { role: 'dj', count: 1, connection_tier: 2, shift: 'night', dealing_tolerance: 70, bribable: false, intel_quality: 4 },
  ],
  mid_club: [
    { role: 'venue_owner', count: 1, connection_tier: 4, shift: 'all', dealing_tolerance: 70, bribable: false, intel_quality: 7 },
    { role: 'venue_manager', count: 1, connection_tier: 3, shift: 'night', dealing_tolerance: 65, bribable: true, intel_quality: 6 },
    { role: 'promoter', count: 1, connection_tier: 2, shift: 'night', dealing_tolerance: 80, bribable: true, intel_quality: 5 },
    { role: 'bartender', count: 1, connection_tier: 2, shift: 'night', dealing_tolerance: 55, bribable: true, intel_quality: 4 },
    { role: 'bouncer', count: 1, connection_tier: 1, shift: 'night', dealing_tolerance: 35, bribable: true, intel_quality: 2 },
    { role: 'dj', count: 1, connection_tier: 1, shift: 'night', dealing_tolerance: 60, bribable: false, intel_quality: 3 },
  ],
  strip_club_top: [
    { role: 'venue_owner', count: 1, connection_tier: 4, shift: 'all', dealing_tolerance: 75, bribable: false, intel_quality: 8 },
    { role: 'venue_manager', count: 1, connection_tier: 3, shift: 'night', dealing_tolerance: 65, bribable: true, intel_quality: 6 },
    { role: 'house_mom', count: 1, connection_tier: 3, shift: 'night', dealing_tolerance: 50, bribable: true, intel_quality: 7 },
    { role: 'bouncer', count: 1, connection_tier: 1, shift: 'night', dealing_tolerance: 30, bribable: true, intel_quality: 2 },
    { role: 'bartender', count: 1, connection_tier: 2, shift: 'night', dealing_tolerance: 55, bribable: true, intel_quality: 4 },
    { role: 'dancer', count: 1, connection_tier: 1, shift: 'night', dealing_tolerance: 70, bribable: false, intel_quality: 5 },
  ],
  strip_club_mid: [
    { role: 'venue_owner', count: 1, connection_tier: 3, shift: 'all', dealing_tolerance: 70, bribable: true, intel_quality: 5 },
    { role: 'bouncer', count: 1, connection_tier: 1, shift: 'night', dealing_tolerance: 30, bribable: true, intel_quality: 2 },
    { role: 'bartender', count: 1, connection_tier: 1, shift: 'night', dealing_tolerance: 50, bribable: true, intel_quality: 3 },
    { role: 'dancer', count: 1, connection_tier: 1, shift: 'night', dealing_tolerance: 65, bribable: false, intel_quality: 4 },
  ],
  strip_club_low: [
    { role: 'venue_owner', count: 1, connection_tier: 2, shift: 'all', dealing_tolerance: 80, bribable: true, intel_quality: 3 },
    { role: 'bouncer', count: 1, connection_tier: 1, shift: 'night', dealing_tolerance: 40, bribable: true, intel_quality: 1 },
    { role: 'dancer', count: 1, connection_tier: 1, shift: 'night', dealing_tolerance: 75, bribable: false, intel_quality: 3 },
  ],
  after_hours: [
    { role: 'venue_owner', count: 1, connection_tier: 4, shift: 'night', dealing_tolerance: 90, bribable: false, intel_quality: 8 },
    { role: 'venue_manager', count: 1, connection_tier: 3, shift: 'night', dealing_tolerance: 85, bribable: true, intel_quality: 6 },
    { role: 'bouncer', count: 1, connection_tier: 1, shift: 'night', dealing_tolerance: 50, bribable: true, intel_quality: 3 },
    { role: 'bartender', count: 1, connection_tier: 2, shift: 'night', dealing_tolerance: 75, bribable: true, intel_quality: 5 },
    { role: 'security', count: 1, connection_tier: 1, shift: 'night', dealing_tolerance: 30, bribable: true, intel_quality: 2 },
  ],
  after_after_hours: [
    { role: 'venue_owner', count: 1, connection_tier: 3, shift: 'all', dealing_tolerance: 95, bribable: false, intel_quality: 7 },
    { role: 'bouncer', count: 1, connection_tier: 1, shift: 'day', dealing_tolerance: 60, bribable: true, intel_quality: 2 },
    { role: 'bartender', count: 1, connection_tier: 2, shift: 'day', dealing_tolerance: 80, bribable: true, intel_quality: 5 },
  ],
  coffee_shop: [
    { role: 'venue_owner', count: 1, connection_tier: 3, shift: 'all', dealing_tolerance: 60, bribable: false, intel_quality: 7 },
    { role: 'budtender', count: 2, connection_tier: 2, shift: 'day', dealing_tolerance: 50, bribable: true, intel_quality: 4 },
    { role: 'security', count: 1, connection_tier: 1, shift: 'all', dealing_tolerance: 20, bribable: true, intel_quality: 2 },
  ],
  bar_lounge: [
    { role: 'venue_owner', count: 1, connection_tier: 3, shift: 'all', dealing_tolerance: 50, bribable: true, intel_quality: 5 },
    { role: 'bartender', count: 1, connection_tier: 1, shift: 'night', dealing_tolerance: 45, bribable: true, intel_quality: 3 },
  ],
  barbershop: [
    { role: 'venue_owner', count: 1, connection_tier: 3, shift: 'day', dealing_tolerance: 60, bribable: false, intel_quality: 6 },
    { role: 'barber', count: 2, connection_tier: 1, shift: 'day', dealing_tolerance: 40, bribable: true, intel_quality: 3 },
  ],
  bodega: [
    { role: 'venue_owner', count: 1, connection_tier: 2, shift: 'all', dealing_tolerance: 55, bribable: true, intel_quality: 4 },
    { role: 'clerk', count: 1, connection_tier: 1, shift: 'day', dealing_tolerance: 40, bribable: true, intel_quality: 2 },
  ],
  auto_shop: [
    { role: 'venue_owner', count: 1, connection_tier: 3, shift: 'day', dealing_tolerance: 65, bribable: false, intel_quality: 5 },
    { role: 'mechanic', count: 1, connection_tier: 2, shift: 'day', dealing_tolerance: 45, bribable: true, intel_quality: 3 },
    { role: 'runner', count: 1, connection_tier: 1, shift: 'day', dealing_tolerance: 50, bribable: true, intel_quality: 2 },
  ],
  social_club: [
    { role: 'venue_owner', count: 1, connection_tier: 5, shift: 'all', dealing_tolerance: 70, bribable: false, intel_quality: 9 },
    { role: 'venue_manager', count: 1, connection_tier: 4, shift: 'all', dealing_tolerance: 60, bribable: false, intel_quality: 7 },
    { role: 'bouncer', count: 1, connection_tier: 2, shift: 'all', dealing_tolerance: 20, bribable: false, intel_quality: 3 },
  ],
  trap_house: [
    { role: 'venue_owner', count: 1, connection_tier: 4, shift: 'all', dealing_tolerance: 100, bribable: false, intel_quality: 5 },
    { role: 'bouncer', count: 1, connection_tier: 1, shift: 'all', dealing_tolerance: 100, bribable: false, intel_quality: 1 },
    { role: 'runner', count: 2, connection_tier: 1, shift: 'all', dealing_tolerance: 100, bribable: false, intel_quality: 2 },
  ],
  pool_hall: [
    { role: 'venue_owner', count: 1, connection_tier: 3, shift: 'all', dealing_tolerance: 60, bribable: true, intel_quality: 5 },
    { role: 'bartender', count: 1, connection_tier: 1, shift: 'night', dealing_tolerance: 45, bribable: true, intel_quality: 3 },
  ],
  pawn_shop: [
    { role: 'venue_owner', count: 1, connection_tier: 3, shift: 'day', dealing_tolerance: 55, bribable: true, intel_quality: 5 },
    { role: 'clerk', count: 1, connection_tier: 1, shift: 'day', dealing_tolerance: 40, bribable: true, intel_quality: 2 },
  ],
  recording_studio: [
    { role: 'venue_owner', count: 1, connection_tier: 3, shift: 'all', dealing_tolerance: 70, bribable: false, intel_quality: 5 },
    { role: 'promoter', count: 1, connection_tier: 2, shift: 'night', dealing_tolerance: 60, bribable: true, intel_quality: 4 },
  ],
  diner: [
    { role: 'venue_owner', count: 1, connection_tier: 2, shift: 'all', dealing_tolerance: 30, bribable: true, intel_quality: 3 },
    { role: 'clerk', count: 1, connection_tier: 1, shift: 'day', dealing_tolerance: 20, bribable: true, intel_quality: 2 },
  ],
};

// ════════════════════════════════════════════════════════════
// NAMED VENUE DEFINITION
// ════════════════════════════════════════════════════════════

export interface NamedVenueDef {
  name: string;
  city: City;
  venue_type: VenueType;
  spot_type: SpotType;
  hierarchy_template: string;
  org_id_ref?: string;        // short_name of linked organization
  open_hour: number;          // 0-23
  close_hour: number;         // 0-23 (wraps midnight)
  heat_multiplier: number;
  price_multiplier: number;
  demand_multiplier: number;
  rep_gate: number;
  mob_tribute_rate: number;
  preferred_drugs: string[];
  neighborhood: string;
  description: string;
  marathon_day?: string;       // day of week for marathon hours
  marathon_close_hour?: number; // extended close time on marathon day
}

// ════════════════════════════════════════════════════════════
// NYC VENUES (10 nightlife + 8 daytime = 18)
// ════════════════════════════════════════════════════════════

export const NYC_VENUES: NamedVenueDef[] = [
  // Nightlife
  { name: 'The Cathedral', city: 'new_york', venue_type: 'mega_club', spot_type: 'club', hierarchy_template: 'mega_club', open_hour: 22, close_hour: 6, heat_multiplier: 0.3, price_multiplier: 1.5, demand_multiplier: 2.0, rep_gate: 20, mob_tribute_rate: 0.10, preferred_drugs: ['ecstasy', 'cocaine', 'ghb', 'ketamine'], neighborhood: 'Chelsea', description: 'Massive three-floor club. Peter Gatien empire. The epicenter of NYC rave culture.' },
  { name: 'The Tunnel', city: 'new_york', venue_type: 'mega_club', spot_type: 'club', hierarchy_template: 'mega_club', open_hour: 22, close_hour: 6, heat_multiplier: 0.3, price_multiplier: 1.4, demand_multiplier: 1.8, rep_gate: 15, mob_tribute_rate: 0.08, preferred_drugs: ['ecstasy', 'cocaine', 'ghb'], neighborhood: 'Chelsea', description: 'Raw underground energy. Hip-hop Sundays legendary.', marathon_day: 'sunday', marathon_close_hour: 13 },
  { name: 'The Palace', city: 'new_york', venue_type: 'mega_club', spot_type: 'club', hierarchy_template: 'mega_club', open_hour: 22, close_hour: 5, heat_multiplier: 0.35, price_multiplier: 1.4, demand_multiplier: 1.7, rep_gate: 15, mob_tribute_rate: 0.08, preferred_drugs: ['ecstasy', 'cocaine', 'ketamine'], neighborhood: 'East Village', description: 'Another Gatien jewel. Diverse crowd, serious dealing.' },
  { name: 'Club Empire', city: 'new_york', venue_type: 'mid_club', spot_type: 'club', hierarchy_template: 'mid_club', open_hour: 22, close_hour: 4, heat_multiplier: 0.4, price_multiplier: 1.3, demand_multiplier: 1.5, rep_gate: 10, mob_tribute_rate: 0.05, preferred_drugs: ['ecstasy', 'cocaine'], neighborhood: 'Lower East Side', description: 'Mid-tier but consistent. Good entry point.' },
  { name: 'Diamond Scores', city: 'new_york', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_top', open_hour: 20, close_hour: 4, heat_multiplier: 0.4, price_multiplier: 1.5, demand_multiplier: 1.6, rep_gate: 25, mob_tribute_rate: 0.15, preferred_drugs: ['cocaine', 'ecstasy', 'ghb'], neighborhood: 'Midtown', description: 'NYC top strip club. Wall Street money. Mob-connected.' },
  { name: 'Neon Girls', city: 'new_york', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_mid', open_hour: 20, close_hour: 4, heat_multiplier: 0.5, price_multiplier: 1.2, demand_multiplier: 1.3, rep_gate: 15, mob_tribute_rate: 0.10, preferred_drugs: ['cocaine', 'ecstasy'], neighborhood: 'Harlem', description: 'Mid-tier club. Good volume, less heat.' },
  { name: 'The Velvet Room', city: 'new_york', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_mid', open_hour: 20, close_hour: 4, heat_multiplier: 0.5, price_multiplier: 1.2, demand_multiplier: 1.2, rep_gate: 10, mob_tribute_rate: 0.08, preferred_drugs: ['cocaine', 'benzos', 'rohypnol'], neighborhood: 'Brooklyn', description: 'Brooklyn strip spot. Connected to local crews.' },
  { name: 'Paradise Lounge', city: 'new_york', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_low', open_hour: 18, close_hour: 4, heat_multiplier: 0.6, price_multiplier: 1.0, demand_multiplier: 1.0, rep_gate: 5, mob_tribute_rate: 0.05, preferred_drugs: ['cocaine', 'benzos', 'marijuana'], neighborhood: 'South Bronx', description: 'Low-end but dangerous. Easy entry, high risk.' },
  { name: 'The Robots', city: 'new_york', venue_type: 'after_hours', spot_type: 'after_party', hierarchy_template: 'after_hours', open_hour: 2, close_hour: 10, heat_multiplier: 0.2, price_multiplier: 1.4, demand_multiplier: 1.5, rep_gate: 20, mob_tribute_rate: 0.05, preferred_drugs: ['ecstasy', 'cocaine', 'ketamine'], neighborhood: 'Lower East Side', description: 'Legendary after-hours. Need connection to get in.' },
  { name: 'The Bunker', city: 'new_york', venue_type: 'after_hours', spot_type: 'after_party', hierarchy_template: 'after_hours', open_hour: 3, close_hour: 10, heat_multiplier: 0.15, price_multiplier: 1.5, demand_multiplier: 1.4, rep_gate: 25, mob_tribute_rate: 0.0, preferred_drugs: ['ecstasy', 'ketamine', 'ghb'], neighborhood: 'Brooklyn', description: 'Underground bunker. Zero cops. Pure freedom.' },
  // Daytime
  { name: 'The Heights Bodega', city: 'new_york', venue_type: 'bodega', spot_type: 'bodega', hierarchy_template: 'bodega', open_hour: 0, close_hour: 0, heat_multiplier: 0.6, price_multiplier: 0.95, demand_multiplier: 0.7, rep_gate: 3, mob_tribute_rate: 0.0, preferred_drugs: ['marijuana', 'benzos', 'cocaine'], neighborhood: 'Washington Heights', description: '24/7 corner store. Dominican neighborhood. Quick hand-to-hand.' },
  { name: 'Alphabet Bodega', city: 'new_york', venue_type: 'bodega', spot_type: 'bodega', hierarchy_template: 'bodega', open_hour: 0, close_hour: 0, heat_multiplier: 0.6, price_multiplier: 0.95, demand_multiplier: 0.7, rep_gate: 3, mob_tribute_rate: 0.0, preferred_drugs: ['marijuana', 'benzos'], neighborhood: 'Alphabet City', description: 'Lower East Side bodega. Counterculture crowd.' },
  { name: "Sal's Barbershop", city: 'new_york', venue_type: 'barbershop', spot_type: 'barbershop', hierarchy_template: 'barbershop', open_hour: 8, close_hour: 18, heat_multiplier: 0.3, price_multiplier: 1.0, demand_multiplier: 0.6, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana', 'benzos'], neighborhood: 'Harlem', description: 'Harlem institution. Everyone comes through here.' },
  { name: 'Ravenite Social Club', city: 'new_york', venue_type: 'social_club', spot_type: 'social_club', hierarchy_template: 'social_club', org_id_ref: 'gambino', open_hour: 0, close_hour: 0, heat_multiplier: 0.1, price_multiplier: 1.2, demand_multiplier: 0.9, rep_gate: 30, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine'], neighborhood: 'Little Italy', description: 'Gambino HQ. You need serious connections to walk in here.' },
  { name: "Vinnie's Auto Body", city: 'new_york', venue_type: 'auto_shop', spot_type: 'auto_shop', hierarchy_template: 'auto_shop', open_hour: 8, close_hour: 18, heat_multiplier: 0.2, price_multiplier: 1.0, demand_multiplier: 0.5, rep_gate: 8, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana'], neighborhood: 'Brooklyn', description: 'Italian-run garage. Back room is always busy.' },
  { name: "Jimmy's Pool Hall", city: 'new_york', venue_type: 'pool_hall', spot_type: 'pool_hall', hierarchy_template: 'pool_hall', open_hour: 12, close_hour: 2, heat_multiplier: 0.5, price_multiplier: 1.05, demand_multiplier: 0.8, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana'], neighborhood: 'Lower East Side', description: 'Hustler hangout. Deals over 8-ball.' },
  { name: 'The Greek Diner', city: 'new_york', venue_type: 'diner', spot_type: 'diner', hierarchy_template: 'diner', open_hour: 0, close_hour: 0, heat_multiplier: 0.6, price_multiplier: 1.0, demand_multiplier: 0.5, rep_gate: 0, mob_tribute_rate: 0.0, preferred_drugs: ['benzos', 'marijuana'], neighborhood: 'Chelsea', description: '24-hour greasy spoon. Nobody asks questions at 4 AM.' },
  { name: "Max's Bar", city: 'new_york', venue_type: 'bar', spot_type: 'bar', hierarchy_template: 'bar_lounge', open_hour: 16, close_hour: 4, heat_multiplier: 0.5, price_multiplier: 1.1, demand_multiplier: 1.0, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'ecstasy', 'benzos'], neighborhood: 'East Village', description: 'Dive bar. Pre-game spot before the clubs open.' },
];

// ════════════════════════════════════════════════════════════
// MIAMI VENUES (9 nightlife + 6 daytime = 15)
// ════════════════════════════════════════════════════════════

export const MIAMI_VENUES: NamedVenueDef[] = [
  { name: 'Liquid Gold', city: 'miami', venue_type: 'mega_club', spot_type: 'club', hierarchy_template: 'mega_club', open_hour: 22, close_hour: 6, heat_multiplier: 0.3, price_multiplier: 1.5, demand_multiplier: 2.0, rep_gate: 20, mob_tribute_rate: 0.10, preferred_drugs: ['ecstasy', 'cocaine', 'ghb'], neighborhood: 'South Beach', description: 'South Beach mega-club. Paciello crew territory.' },
  { name: 'Amnesia', city: 'miami', venue_type: 'mega_club', spot_type: 'club', hierarchy_template: 'mega_club', open_hour: 23, close_hour: 6, heat_multiplier: 0.3, price_multiplier: 1.4, demand_multiplier: 1.8, rep_gate: 15, mob_tribute_rate: 0.08, preferred_drugs: ['ecstasy', 'cocaine', 'ketamine'], neighborhood: 'South Beach', description: 'Dance music paradise. International crowd.', marathon_day: 'friday', marathon_close_hour: 10 },
  { name: 'Cameo Theater', city: 'miami', venue_type: 'mid_club', spot_type: 'club', hierarchy_template: 'mid_club', open_hour: 22, close_hour: 5, heat_multiplier: 0.4, price_multiplier: 1.3, demand_multiplier: 1.5, rep_gate: 10, mob_tribute_rate: 0.05, preferred_drugs: ['ecstasy', 'cocaine'], neighborhood: 'South Beach', description: 'Art deco venue. Mixed crowd, good dealing.' },
  { name: 'Club Salvation', city: 'miami', venue_type: 'mid_club', spot_type: 'club', hierarchy_template: 'mid_club', open_hour: 22, close_hour: 4, heat_multiplier: 0.45, price_multiplier: 1.2, demand_multiplier: 1.3, rep_gate: 8, mob_tribute_rate: 0.0, preferred_drugs: ['ecstasy', 'cocaine', 'ghb'], neighborhood: 'Wynwood', description: 'Wynwood underground. Grittier, more volume.' },
  { name: "Tootsie's", city: 'miami', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_top', open_hour: 12, close_hour: 6, heat_multiplier: 0.4, price_multiplier: 1.4, demand_multiplier: 1.6, rep_gate: 20, mob_tribute_rate: 0.12, preferred_drugs: ['cocaine', 'ecstasy', 'ghb'], neighborhood: 'Downtown', description: 'Miami institution. Huge, connected, premium.' },
  { name: 'Gold Rush', city: 'miami', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_mid', open_hour: 18, close_hour: 4, heat_multiplier: 0.5, price_multiplier: 1.2, demand_multiplier: 1.3, rep_gate: 12, mob_tribute_rate: 0.08, preferred_drugs: ['cocaine', 'ecstasy'], neighborhood: 'Hialeah', description: 'Cuban area strip club. Good cocaine market.' },
  { name: "Scarlett's", city: 'miami', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_mid', open_hour: 18, close_hour: 4, heat_multiplier: 0.5, price_multiplier: 1.2, demand_multiplier: 1.2, rep_gate: 10, mob_tribute_rate: 0.06, preferred_drugs: ['cocaine', 'benzos', 'rohypnol'], neighborhood: 'Coconut Grove', description: 'Upscale area but dirty inside.' },
  { name: 'Solid Gold', city: 'miami', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_low', open_hour: 16, close_hour: 4, heat_multiplier: 0.6, price_multiplier: 1.0, demand_multiplier: 1.0, rep_gate: 5, mob_tribute_rate: 0.05, preferred_drugs: ['cocaine', 'marijuana', 'benzos'], neighborhood: 'Liberty City', description: 'Low-end. Street-level entry point.' },
  { name: 'Bar 609', city: 'miami', venue_type: 'after_hours', spot_type: 'after_party', hierarchy_template: 'after_hours', open_hour: 2, close_hour: 10, heat_multiplier: 0.2, price_multiplier: 1.4, demand_multiplier: 1.5, rep_gate: 18, mob_tribute_rate: 0.05, preferred_drugs: ['ecstasy', 'cocaine', 'ketamine'], neighborhood: 'Wynwood', description: 'Warehouse after-hours. The real party starts here.' },
  // Daytime
  { name: 'La Ventanita', city: 'miami', venue_type: 'bodega', spot_type: 'bodega', hierarchy_template: 'bodega', open_hour: 6, close_hour: 22, heat_multiplier: 0.6, price_multiplier: 0.95, demand_multiplier: 0.7, rep_gate: 3, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana', 'benzos'], neighborhood: 'Little Havana', description: 'Cuban coffee window. Everyone comes through for colada and a quick deal.' },
  { name: 'Coconut Grove Marina', city: 'miami', venue_type: 'auto_shop', spot_type: 'auto_shop', hierarchy_template: 'auto_shop', open_hour: 7, close_hour: 18, heat_multiplier: 0.2, price_multiplier: 1.1, demand_multiplier: 0.5, rep_gate: 10, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana'], neighborhood: 'Coconut Grove', description: 'Boat repair shop. Stash spots, smuggling connections.' },
  { name: "Ray's Auto Custom", city: 'miami', venue_type: 'auto_shop', spot_type: 'auto_shop', hierarchy_template: 'auto_shop', open_hour: 8, close_hour: 18, heat_multiplier: 0.2, price_multiplier: 1.0, demand_multiplier: 0.5, rep_gate: 8, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana'], neighborhood: 'Overtown', description: 'Custom auto shop. Hidden compartments a specialty.' },
  { name: 'Liberty Check Cash', city: 'miami', venue_type: 'check_casher', spot_type: 'check_casher', hierarchy_template: 'pawn_shop', open_hour: 8, close_hour: 20, heat_multiplier: 0.4, price_multiplier: 1.0, demand_multiplier: 0.3, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['benzos'], neighborhood: 'Liberty City', description: 'Cash-checking spot. Laundering connections.' },
  { name: 'Overtown Pool Room', city: 'miami', venue_type: 'pool_hall', spot_type: 'pool_hall', hierarchy_template: 'pool_hall', open_hour: 12, close_hour: 2, heat_multiplier: 0.5, price_multiplier: 1.0, demand_multiplier: 0.8, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana'], neighborhood: 'Overtown', description: 'Old-school pool hall. Connected to local crews.' },
  { name: 'The Mutiny Diner', city: 'miami', venue_type: 'diner', spot_type: 'diner', hierarchy_template: 'diner', open_hour: 0, close_hour: 0, heat_multiplier: 0.6, price_multiplier: 1.0, demand_multiplier: 0.5, rep_gate: 0, mob_tribute_rate: 0.0, preferred_drugs: ['benzos', 'marijuana'], neighborhood: 'Coconut Grove', description: '24-hour diner near the Mutiny Hotel. Cocaine cowboys territory.' },
];

// ════════════════════════════════════════════════════════════
// LA VENUES (8 nightlife + 6 daytime = 14)
// ════════════════════════════════════════════════════════════

export const LA_VENUES: NamedVenueDef[] = [
  { name: 'Glam Slam', city: 'los_angeles', venue_type: 'mega_club', spot_type: 'club', hierarchy_template: 'mega_club', open_hour: 22, close_hour: 4, heat_multiplier: 0.3, price_multiplier: 1.4, demand_multiplier: 1.8, rep_gate: 18, mob_tribute_rate: 0.08, preferred_drugs: ['ecstasy', 'cocaine', 'ghb'], neighborhood: 'Downtown', description: 'Prince-owned mega-club. Hollywood crowd. Premium market.' },
  { name: 'The Exchange', city: 'los_angeles', venue_type: 'mega_club', spot_type: 'club', hierarchy_template: 'mega_club', open_hour: 22, close_hour: 4, heat_multiplier: 0.35, price_multiplier: 1.3, demand_multiplier: 1.7, rep_gate: 15, mob_tribute_rate: 0.06, preferred_drugs: ['ecstasy', 'cocaine', 'ketamine'], neighborhood: 'Downtown', description: 'Downtown warehouse conversion. Serious rave culture.' },
  { name: 'Probe', city: 'los_angeles', venue_type: 'mid_club', spot_type: 'club', hierarchy_template: 'mid_club', open_hour: 22, close_hour: 4, heat_multiplier: 0.4, price_multiplier: 1.2, demand_multiplier: 1.4, rep_gate: 10, mob_tribute_rate: 0.0, preferred_drugs: ['ecstasy', 'ghb', 'ketamine'], neighborhood: 'Hollywood', description: 'Underground club. LGBTQ+ scene, heavy party drug culture.' },
  { name: 'Monday Social', city: 'los_angeles', venue_type: 'mid_club', spot_type: 'club', hierarchy_template: 'mid_club', open_hour: 22, close_hour: 4, heat_multiplier: 0.4, price_multiplier: 1.2, demand_multiplier: 1.3, rep_gate: 8, mob_tribute_rate: 0.0, preferred_drugs: ['ecstasy', 'cocaine'], neighborhood: 'Silver Lake', description: 'Weekly party turned permanent. Industry crowd.' },
  { name: 'Seventh Veil', city: 'los_angeles', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_top', open_hour: 18, close_hour: 4, heat_multiplier: 0.4, price_multiplier: 1.4, demand_multiplier: 1.5, rep_gate: 20, mob_tribute_rate: 0.12, preferred_drugs: ['cocaine', 'ecstasy', 'benzos', 'steroids'], neighborhood: 'Hollywood', description: 'Sunset Strip legend. Celebrity clientele.' },
  { name: 'Crazy Girls', city: 'los_angeles', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_mid', open_hour: 18, close_hour: 4, heat_multiplier: 0.5, price_multiplier: 1.2, demand_multiplier: 1.2, rep_gate: 12, mob_tribute_rate: 0.08, preferred_drugs: ['cocaine', 'ecstasy'], neighborhood: 'Hollywood', description: 'Hollywood Blvd staple. Good for fast cocaine sales.' },
  { name: 'Body Shop', city: 'los_angeles', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_mid', open_hour: 18, close_hour: 4, heat_multiplier: 0.5, price_multiplier: 1.1, demand_multiplier: 1.1, rep_gate: 8, mob_tribute_rate: 0.05, preferred_drugs: ['cocaine', 'benzos'], neighborhood: 'Sunset Strip', description: 'Sunset Strip dive. Connected to local crews.' },
  { name: "Jumbo's Clown Room", city: 'los_angeles', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_low', open_hour: 20, close_hour: 2, heat_multiplier: 0.6, price_multiplier: 1.0, demand_multiplier: 0.9, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana', 'benzos'], neighborhood: 'Hollywood', description: 'Dive bar with go-go dancers. Counterculture crowd.' },
  // Daytime
  { name: "Norm's", city: 'los_angeles', venue_type: 'diner', spot_type: 'diner', hierarchy_template: 'diner', open_hour: 0, close_hour: 0, heat_multiplier: 0.6, price_multiplier: 1.0, demand_multiplier: 0.5, rep_gate: 0, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana', 'benzos'], neighborhood: 'La Cienega', description: '24-hour neon googie diner. LA institution since the 50s. Coffee, pancakes, and conversation at any hour.' },
  { name: 'Slauson Swap', city: 'los_angeles', venue_type: 'diner', spot_type: 'swap_meet', hierarchy_template: 'bodega', open_hour: 8, close_hour: 17, heat_multiplier: 1.0, price_multiplier: 0.9, demand_multiplier: 0.6, rep_gate: 0, mob_tribute_rate: 0.0, preferred_drugs: ['marijuana', 'cocaine'], neighborhood: 'South Central', description: 'Open-air swap meet. High foot traffic, high visibility.' },
  { name: 'Crenshaw Car Wash', city: 'los_angeles', venue_type: 'auto_shop', spot_type: 'car_wash', hierarchy_template: 'auto_shop', open_hour: 8, close_hour: 20, heat_multiplier: 0.3, price_multiplier: 1.0, demand_multiplier: 0.4, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana'], neighborhood: 'South Central', description: 'Front business. Clean your car, clean your money.' },
  { name: 'MacArthur Park', city: 'los_angeles', venue_type: 'diner', spot_type: 'park', hierarchy_template: 'bodega', open_hour: 8, close_hour: 22, heat_multiplier: 0.7, price_multiplier: 0.9, demand_multiplier: 0.6, rep_gate: 0, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana', 'benzos'], neighborhood: 'Koreatown', description: 'Famous dealing park. Open-air market vibes.' },
  { name: 'Koreatown Barbershop', city: 'los_angeles', venue_type: 'barbershop', spot_type: 'barbershop', hierarchy_template: 'barbershop', open_hour: 8, close_hour: 18, heat_multiplier: 0.3, price_multiplier: 1.0, demand_multiplier: 0.6, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana'], neighborhood: 'Koreatown', description: 'Community institution. Back room is a different story.' },
  { name: 'Echo Park Studios', city: 'los_angeles', venue_type: 'recording_studio', spot_type: 'recording_studio', hierarchy_template: 'recording_studio', open_hour: 12, close_hour: 0, heat_multiplier: 0.3, price_multiplier: 1.1, demand_multiplier: 0.7, rep_gate: 10, mob_tribute_rate: 0.0, preferred_drugs: ['marijuana', 'cocaine', 'benzos'], neighborhood: 'Echo Park', description: 'Recording studio. Where music meets the hustle.' },
  { name: 'Venice Boardwalk', city: 'los_angeles', venue_type: 'diner', spot_type: 'park', hierarchy_template: 'bodega', open_hour: 8, close_hour: 22, heat_multiplier: 0.7, price_multiplier: 0.9, demand_multiplier: 0.6, rep_gate: 0, mob_tribute_rate: 0.0, preferred_drugs: ['marijuana', 'ecstasy', 'benzos'], neighborhood: 'Venice Beach', description: 'Open-air boardwalk. Tourist traffic, easy sales, high visibility.' },
];

// ════════════════════════════════════════════════════════════
// CHICAGO VENUES (8 nightlife + 6 daytime = 14)
// ════════════════════════════════════════════════════════════

export const CHICAGO_VENUES: NamedVenueDef[] = [
  { name: "Medusa's", city: 'chicago', venue_type: 'mega_club', spot_type: 'club', hierarchy_template: 'mega_club', open_hour: 22, close_hour: 5, heat_multiplier: 0.3, price_multiplier: 1.4, demand_multiplier: 1.8, rep_gate: 15, mob_tribute_rate: 0.08, preferred_drugs: ['ecstasy', 'cocaine', 'ghb'], neighborhood: 'Wicker Park', description: 'All-ages industrial club. Birthplace of Chicago rave.' },
  { name: 'Smart Bar', city: 'chicago', venue_type: 'mid_club', spot_type: 'club', hierarchy_template: 'mid_club', open_hour: 22, close_hour: 4, heat_multiplier: 0.35, price_multiplier: 1.3, demand_multiplier: 1.5, rep_gate: 12, mob_tribute_rate: 0.05, preferred_drugs: ['ecstasy', 'cocaine', 'ketamine'], neighborhood: 'Wicker Park', description: 'House music institution. Connected to underground.' },
  { name: 'Crobar', city: 'chicago', venue_type: 'mega_club', spot_type: 'club', hierarchy_template: 'mega_club', open_hour: 22, close_hour: 5, heat_multiplier: 0.3, price_multiplier: 1.4, demand_multiplier: 1.7, rep_gate: 15, mob_tribute_rate: 0.10, preferred_drugs: ['ecstasy', 'cocaine', 'ghb', 'ketamine'], neighborhood: 'West Loop', description: 'Massive multi-room club. Heavy party drug scene.', marathon_day: 'saturday', marathon_close_hour: 8 },
  { name: 'The Shelter', city: 'chicago', venue_type: 'mid_club', spot_type: 'club', hierarchy_template: 'mid_club', open_hour: 22, close_hour: 4, heat_multiplier: 0.4, price_multiplier: 1.2, demand_multiplier: 1.3, rep_gate: 8, mob_tribute_rate: 0.0, preferred_drugs: ['ecstasy', 'marijuana'], neighborhood: 'Logan Square', description: 'Underground basement club. Raw energy.' },
  { name: 'Excalibur', city: 'chicago', venue_type: 'mega_club', spot_type: 'club', hierarchy_template: 'mega_club', open_hour: 21, close_hour: 4, heat_multiplier: 0.35, price_multiplier: 1.3, demand_multiplier: 1.6, rep_gate: 12, mob_tribute_rate: 0.08, preferred_drugs: ['ecstasy', 'cocaine', 'ghb'], neighborhood: 'River North', description: 'Castle-themed mega-club. Tourist and local mix.' },
  { name: 'The Admiral', city: 'chicago', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_top', open_hour: 18, close_hour: 4, heat_multiplier: 0.4, price_multiplier: 1.3, demand_multiplier: 1.4, rep_gate: 18, mob_tribute_rate: 0.12, preferred_drugs: ['cocaine', 'ecstasy', 'benzos', 'rohypnol'], neighborhood: 'South Side', description: 'Chicago top strip club. Outfit-connected.' },
  { name: 'Pink Monkey', city: 'chicago', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_mid', open_hour: 18, close_hour: 4, heat_multiplier: 0.5, price_multiplier: 1.1, demand_multiplier: 1.2, rep_gate: 10, mob_tribute_rate: 0.06, preferred_drugs: ['cocaine', 'benzos'], neighborhood: 'Pilsen', description: 'Mid-tier club. Latin Kings territory adjacent.' },
  { name: 'Club Paradise', city: 'chicago', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_low', open_hour: 18, close_hour: 4, heat_multiplier: 0.6, price_multiplier: 1.0, demand_multiplier: 1.0, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana', 'benzos'], neighborhood: 'Englewood', description: 'South Side dive. GD territory. Dangerous but profitable.' },
  // Daytime
  { name: "Harold's Chicken", city: 'chicago', venue_type: 'diner', spot_type: 'diner', hierarchy_template: 'diner', open_hour: 10, close_hour: 2, heat_multiplier: 0.6, price_multiplier: 1.0, demand_multiplier: 0.5, rep_gate: 0, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana', 'benzos'], neighborhood: 'South Side', description: 'South Side chicken shack. Everyone comes through.' },
  { name: 'White Palace Grill', city: 'chicago', venue_type: 'diner', spot_type: 'diner', hierarchy_template: 'diner', open_hour: 0, close_hour: 0, heat_multiplier: 0.6, price_multiplier: 1.0, demand_multiplier: 0.5, rep_gate: 0, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana', 'benzos'], neighborhood: 'South Loop', description: '24-hour greasy spoon since 1939. Cops, hustlers, and third-shift workers. Nobody asks questions.' },
  { name: 'Englewood Barbershop', city: 'chicago', venue_type: 'barbershop', spot_type: 'barbershop', hierarchy_template: 'barbershop', open_hour: 8, close_hour: 18, heat_multiplier: 0.3, price_multiplier: 1.0, demand_multiplier: 0.6, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana'], neighborhood: 'Englewood', description: 'GD-controlled barbershop. Community hub.' },
  { name: 'Humboldt Park Courts', city: 'chicago', venue_type: 'diner', spot_type: 'basketball_court', hierarchy_template: 'bodega', open_hour: 8, close_hour: 22, heat_multiplier: 0.7, price_multiplier: 0.9, demand_multiplier: 0.6, rep_gate: 0, mob_tribute_rate: 0.0, preferred_drugs: ['marijuana', 'cocaine'], neighborhood: 'Humboldt Park', description: 'Basketball courts. Open-air dealing under hoops.' },
  { name: 'The Outfit Club', city: 'chicago', venue_type: 'social_club', spot_type: 'social_club', hierarchy_template: 'social_club', open_hour: 0, close_hour: 0, heat_multiplier: 0.1, price_multiplier: 1.2, demand_multiplier: 0.9, rep_gate: 30, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine'], neighborhood: 'Bridgeport', description: 'Chicago Outfit social club. Serious connections only.' },
  { name: 'Division Pool Hall', city: 'chicago', venue_type: 'pool_hall', spot_type: 'pool_hall', hierarchy_template: 'pool_hall', open_hour: 12, close_hour: 2, heat_multiplier: 0.5, price_multiplier: 1.0, demand_multiplier: 0.8, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana'], neighborhood: 'Wicker Park', description: 'Hipster-meets-hustler pool hall.' },
  { name: 'West Loop Trap', city: 'chicago', venue_type: 'trap_house', spot_type: 'trap_house', hierarchy_template: 'trap_house', open_hour: 0, close_hour: 0, heat_multiplier: 1.5, price_multiplier: 1.0, demand_multiplier: 1.6, rep_gate: 15, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'benzos'], neighborhood: 'West Loop', description: '24/7 trap spot. High volume, high heat, high risk.' },
];

// ════════════════════════════════════════════════════════════
// DETROIT VENUES (7 nightlife + 6 daytime = 13)
// ════════════════════════════════════════════════════════════

export const DETROIT_VENUES: NamedVenueDef[] = [
  { name: 'The Institute', city: 'detroit', venue_type: 'mega_club', spot_type: 'club', hierarchy_template: 'mega_club', open_hour: 22, close_hour: 6, heat_multiplier: 0.3, price_multiplier: 1.3, demand_multiplier: 1.7, rep_gate: 15, mob_tribute_rate: 0.0, preferred_drugs: ['ecstasy', 'cocaine', 'ghb'], neighborhood: 'Midtown', description: 'Detroit techno cathedral. The sound was born here.' },
  { name: 'Motor Lounge', city: 'detroit', venue_type: 'mid_club', spot_type: 'club', hierarchy_template: 'mid_club', open_hour: 22, close_hour: 4, heat_multiplier: 0.4, price_multiplier: 1.2, demand_multiplier: 1.4, rep_gate: 10, mob_tribute_rate: 0.0, preferred_drugs: ['ecstasy', 'cocaine', 'ketamine'], neighborhood: 'Corktown', description: 'Live music and techno. Hamtramck crew territory.' },
  { name: 'The Detroit Shelter', city: 'detroit', venue_type: 'mid_club', spot_type: 'club', hierarchy_template: 'mid_club', open_hour: 22, close_hour: 4, heat_multiplier: 0.4, price_multiplier: 1.2, demand_multiplier: 1.3, rep_gate: 8, mob_tribute_rate: 0.0, preferred_drugs: ['ecstasy', 'cocaine'], neighborhood: 'Greektown', description: 'Basement club. Raw Detroit underground.' },
  { name: 'The Packard', city: 'detroit', venue_type: 'mega_club', spot_type: 'warehouse_rave', hierarchy_template: 'mega_club', open_hour: 22, close_hour: 6, heat_multiplier: 0.2, price_multiplier: 1.3, demand_multiplier: 1.8, rep_gate: 18, mob_tribute_rate: 0.0, preferred_drugs: ['ecstasy', 'ghb', 'ketamine'], neighborhood: 'Eastern Market', description: 'Abandoned Packard Plant raves. Legendary warehouse parties.', marathon_day: 'saturday', marathon_close_hour: 10 },
  { name: "BT's Executive", city: 'detroit', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_top', open_hour: 18, close_hour: 4, heat_multiplier: 0.4, price_multiplier: 1.3, demand_multiplier: 1.4, rep_gate: 18, mob_tribute_rate: 0.10, preferred_drugs: ['cocaine', 'ecstasy', 'benzos'], neighborhood: 'Southwest', description: 'Detroit top strip club. BMF territory.' },
  { name: 'Bouzouki', city: 'detroit', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_mid', open_hour: 18, close_hour: 4, heat_multiplier: 0.5, price_multiplier: 1.1, demand_multiplier: 1.2, rep_gate: 10, mob_tribute_rate: 0.06, preferred_drugs: ['cocaine', 'ecstasy'], neighborhood: 'Greektown', description: 'Greektown strip spot. Mixed clientele.' },
  { name: 'Landing Strip', city: 'detroit', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_low', open_hour: 18, close_hour: 4, heat_multiplier: 0.6, price_multiplier: 1.0, demand_multiplier: 1.0, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana', 'benzos'], neighborhood: 'Brightmoor', description: 'Dive strip club. Dangerous neighborhood, easy money.' },
  // Daytime
  { name: 'Coney Island', city: 'detroit', venue_type: 'diner', spot_type: 'diner', hierarchy_template: 'diner', open_hour: 0, close_hour: 0, heat_multiplier: 0.6, price_multiplier: 1.0, demand_multiplier: 0.5, rep_gate: 0, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana', 'benzos'], neighborhood: 'Greektown', description: '24-hour Coney Island. Detroit institution. Everyone eats here.' },
  { name: "BJ's Party Store", city: 'detroit', venue_type: 'party_store', spot_type: 'party_store', hierarchy_template: 'bodega', open_hour: 0, close_hour: 0, heat_multiplier: 0.8, price_multiplier: 0.95, demand_multiplier: 0.7, rep_gate: 3, mob_tribute_rate: 0.0, preferred_drugs: ['marijuana', 'cocaine', 'benzos'], neighborhood: 'Hamtramck', description: 'Corner party store. Lottery, liquor, and a little something extra.' },
  { name: 'Brightmoor Trap', city: 'detroit', venue_type: 'trap_house', spot_type: 'trap_house', hierarchy_template: 'trap_house', open_hour: 0, close_hour: 0, heat_multiplier: 1.5, price_multiplier: 1.0, demand_multiplier: 1.6, rep_gate: 15, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'benzos'], neighborhood: 'Brightmoor', description: 'Abandoned house turned trap. High volume, high risk.' },
  { name: 'Eastern Market Shop', city: 'detroit', venue_type: 'auto_shop', spot_type: 'auto_shop', hierarchy_template: 'auto_shop', open_hour: 8, close_hour: 18, heat_multiplier: 0.2, price_multiplier: 1.0, demand_multiplier: 0.5, rep_gate: 8, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana'], neighborhood: 'Eastern Market', description: 'Auto repair and stash spot. BMF adjacent.' },
  { name: 'Hamtramck Pawn', city: 'detroit', venue_type: 'diner', spot_type: 'pawn_shop', hierarchy_template: 'pawn_shop', open_hour: 9, close_hour: 19, heat_multiplier: 0.4, price_multiplier: 1.0, demand_multiplier: 0.5, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['benzos', 'cocaine'], neighborhood: 'Hamtramck', description: 'Pawn shop and fence. Good for benzos connections.' },
  { name: 'Southwest Barbershop', city: 'detroit', venue_type: 'barbershop', spot_type: 'barbershop', hierarchy_template: 'barbershop', open_hour: 8, close_hour: 18, heat_multiplier: 0.3, price_multiplier: 1.0, demand_multiplier: 0.6, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana'], neighborhood: 'Southwest', description: 'Mexican-American neighborhood barbershop. Tight community.' },
];

// ════════════════════════════════════════════════════════════
// HOUSTON VENUES (7 nightlife + 6 daytime = 13)
// ════════════════════════════════════════════════════════════

export const HOUSTON_VENUES: NamedVenueDef[] = [
  { name: 'Numbers', city: 'houston', venue_type: 'mega_club', spot_type: 'club', hierarchy_template: 'mega_club', open_hour: 22, close_hour: 4, heat_multiplier: 0.3, price_multiplier: 1.3, demand_multiplier: 1.7, rep_gate: 15, mob_tribute_rate: 0.0, preferred_drugs: ['ecstasy', 'cocaine', 'ghb'], neighborhood: 'Montrose', description: 'Houston industrial/goth institution. Heavy party drug scene.' },
  { name: "Rich's", city: 'houston', venue_type: 'mid_club', spot_type: 'club', hierarchy_template: 'mid_club', open_hour: 22, close_hour: 4, heat_multiplier: 0.4, price_multiplier: 1.2, demand_multiplier: 1.4, rep_gate: 10, mob_tribute_rate: 0.0, preferred_drugs: ['ecstasy', 'cocaine', 'ketamine'], neighborhood: 'Montrose', description: 'Montrose dance club. Mixed crowd, consistent demand.' },
  { name: 'The Abyss', city: 'houston', venue_type: 'mid_club', spot_type: 'club', hierarchy_template: 'mid_club', open_hour: 22, close_hour: 4, heat_multiplier: 0.4, price_multiplier: 1.2, demand_multiplier: 1.3, rep_gate: 8, mob_tribute_rate: 0.0, preferred_drugs: ['ecstasy', 'ghb', 'ketamine'], neighborhood: 'Midtown', description: 'Goth/industrial club. Underground crowd.' },
  { name: 'Spy Bar', city: 'houston', venue_type: 'mid_club', spot_type: 'club', hierarchy_template: 'mid_club', open_hour: 22, close_hour: 4, heat_multiplier: 0.4, price_multiplier: 1.2, demand_multiplier: 1.3, rep_gate: 8, mob_tribute_rate: 0.0, preferred_drugs: ['ecstasy', 'cocaine'], neighborhood: 'Heights', description: 'Trendy bar-club. Houston nightlife connector.' },
  { name: 'The Colorado', city: 'houston', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_top', open_hour: 18, close_hour: 4, heat_multiplier: 0.4, price_multiplier: 1.3, demand_multiplier: 1.4, rep_gate: 18, mob_tribute_rate: 0.08, preferred_drugs: ['cocaine', 'ecstasy', 'benzos', 'steroids'], neighborhood: 'Third Ward', description: 'Houston premier strip club. Rap-A-Lot crew territory.' },
  { name: 'Treasures', city: 'houston', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_mid', open_hour: 18, close_hour: 4, heat_multiplier: 0.5, price_multiplier: 1.2, demand_multiplier: 1.2, rep_gate: 12, mob_tribute_rate: 0.06, preferred_drugs: ['cocaine', 'benzos', 'steroids'], neighborhood: 'Midtown', description: 'Upscale strip club. Oil money clientele.' },
  { name: "Men's Club", city: 'houston', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_mid', open_hour: 18, close_hour: 4, heat_multiplier: 0.5, price_multiplier: 1.2, demand_multiplier: 1.2, rep_gate: 10, mob_tribute_rate: 0.05, preferred_drugs: ['cocaine', 'ecstasy'], neighborhood: 'East End', description: 'Gentleman club. Houston dealing staple.' },
  // Daytime
  { name: 'Screwed Up Records', city: 'houston', venue_type: 'recording_studio', spot_type: 'recording_studio', hierarchy_template: 'recording_studio', open_hour: 12, close_hour: 0, heat_multiplier: 0.3, price_multiplier: 1.1, demand_multiplier: 0.7, rep_gate: 10, mob_tribute_rate: 0.0, preferred_drugs: ['benzos', 'marijuana', 'cocaine'], neighborhood: 'Third Ward', description: 'DJ Screw shop. Lean, weed, and chopped & screwed.' },
  { name: 'Third Ward Barbershop', city: 'houston', venue_type: 'barbershop', spot_type: 'barbershop', hierarchy_template: 'barbershop', open_hour: 8, close_hour: 18, heat_multiplier: 0.3, price_multiplier: 1.0, demand_multiplier: 0.6, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana', 'benzos'], neighborhood: 'Third Ward', description: 'Community barbershop. Connected to local crews.' },
  { name: 'Acres Homes Bodega', city: 'houston', venue_type: 'bodega', spot_type: 'bodega', hierarchy_template: 'bodega', open_hour: 0, close_hour: 0, heat_multiplier: 0.6, price_multiplier: 0.95, demand_multiplier: 0.7, rep_gate: 3, mob_tribute_rate: 0.0, preferred_drugs: ['marijuana', 'benzos', 'cocaine'], neighborhood: 'Acres Homes', description: 'Corner store in Acres Homes. Steady flow.' },
  { name: 'Fifth Ward Car Lot', city: 'houston', venue_type: 'auto_shop', spot_type: 'auto_shop', hierarchy_template: 'auto_shop', open_hour: 8, close_hour: 18, heat_multiplier: 0.2, price_multiplier: 1.0, demand_multiplier: 0.5, rep_gate: 8, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana'], neighborhood: 'Fifth Ward', description: 'Used car lot. Cash deals. Hidden compartment specialists.' },
  { name: 'House of Pies', city: 'houston', venue_type: 'diner', spot_type: 'diner', hierarchy_template: 'diner', open_hour: 0, close_hour: 0, heat_multiplier: 0.6, price_multiplier: 1.0, demand_multiplier: 0.5, rep_gate: 0, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana', 'benzos'], neighborhood: 'Montrose', description: '24-hour Houston institution. Pie and coffee at 3 AM. Deals happen in the back booths.' },
  { name: 'Greenspoint Check Cash', city: 'houston', venue_type: 'check_casher', spot_type: 'check_casher', hierarchy_template: 'pawn_shop', open_hour: 8, close_hour: 20, heat_multiplier: 0.4, price_multiplier: 1.0, demand_multiplier: 0.3, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['benzos'], neighborhood: 'Greenspoint', description: 'Check cashing and wire transfers. Laundering hub.' },
  { name: 'Montrose Pool Hall', city: 'houston', venue_type: 'pool_hall', spot_type: 'pool_hall', hierarchy_template: 'pool_hall', open_hour: 12, close_hour: 2, heat_multiplier: 0.5, price_multiplier: 1.0, demand_multiplier: 0.8, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana'], neighborhood: 'Montrose', description: 'Hustler hangout. Good pre-club dealing spot.' },
];

// ════════════════════════════════════════════════════════════
// AMSTERDAM VENUES (11 nightlife + 5 daytime = 16)
// ════════════════════════════════════════════════════════════

export const AMSTERDAM_VENUES: NamedVenueDef[] = [
  // Coffee Shops
  { name: 'The Bulldog', city: 'amsterdam', venue_type: 'coffee_shop', spot_type: 'coffee_shop', hierarchy_template: 'coffee_shop', open_hour: 10, close_hour: 0, heat_multiplier: 0.05, price_multiplier: 1.1, demand_multiplier: 1.2, rep_gate: 0, mob_tribute_rate: 0.0, preferred_drugs: ['marijuana', 'ecstasy'], neighborhood: 'Red Light District', description: 'Tourist-packed original. Legal weed, back-room ecstasy connections.' },
  { name: 'De Dampkring', city: 'amsterdam', venue_type: 'coffee_shop', spot_type: 'coffee_shop', hierarchy_template: 'coffee_shop', open_hour: 10, close_hour: 0, heat_multiplier: 0.05, price_multiplier: 1.2, demand_multiplier: 1.3, rep_gate: 0, mob_tribute_rate: 0.0, preferred_drugs: ['marijuana', 'ecstasy'], neighborhood: 'Jordaan', description: 'Award-winning hash. Local crowd. Quality connections.' },
  { name: 'Grey Area', city: 'amsterdam', venue_type: 'coffee_shop', spot_type: 'coffee_shop', hierarchy_template: 'coffee_shop', open_hour: 12, close_hour: 0, heat_multiplier: 0.05, price_multiplier: 1.3, demand_multiplier: 1.2, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['marijuana', 'ecstasy'], neighborhood: 'Jordaan', description: 'American-owned. Quality focus. Good intel nexus.' },
  { name: "Barney's", city: 'amsterdam', venue_type: 'coffee_shop', spot_type: 'coffee_shop', hierarchy_template: 'coffee_shop', open_hour: 9, close_hour: 1, heat_multiplier: 0.05, price_multiplier: 1.2, demand_multiplier: 1.2, rep_gate: 0, mob_tribute_rate: 0.0, preferred_drugs: ['marijuana', 'ecstasy'], neighborhood: 'Leidseplein', description: 'Famous coffee shop. Upmarket crowd. Connection introducer.' },
  { name: 'Greenhouse', city: 'amsterdam', venue_type: 'coffee_shop', spot_type: 'coffee_shop', hierarchy_template: 'coffee_shop', open_hour: 9, close_hour: 1, heat_multiplier: 0.05, price_multiplier: 1.1, demand_multiplier: 1.2, rep_gate: 0, mob_tribute_rate: 0.0, preferred_drugs: ['marijuana', 'ecstasy'], neighborhood: 'Rembrandtplein', description: 'Chain coffee shop. Good volume, consistent supply.' },
  // Mega-clubs
  { name: 'RoXY', city: 'amsterdam', venue_type: 'mega_club', spot_type: 'club', hierarchy_template: 'mega_club', open_hour: 23, close_hour: 6, heat_multiplier: 0.2, price_multiplier: 1.5, demand_multiplier: 2.0, rep_gate: 15, mob_tribute_rate: 0.0, preferred_drugs: ['ecstasy', 'cocaine', 'ghb', 'ketamine'], neighborhood: 'Leidseplein', description: 'Amsterdam legendary mega-club. Ecstasy paradise.', marathon_day: 'saturday', marathon_close_hour: 12 },
  { name: 'Escape', city: 'amsterdam', venue_type: 'mega_club', spot_type: 'club', hierarchy_template: 'mega_club', open_hour: 23, close_hour: 5, heat_multiplier: 0.25, price_multiplier: 1.4, demand_multiplier: 1.8, rep_gate: 12, mob_tribute_rate: 0.0, preferred_drugs: ['ecstasy', 'cocaine', 'ghb'], neighborhood: 'Rembrandtplein', description: 'Major dance club. International DJs. High pill demand.' },
  { name: 'Melkweg', city: 'amsterdam', venue_type: 'mid_club', spot_type: 'club', hierarchy_template: 'mid_club', open_hour: 21, close_hour: 5, heat_multiplier: 0.3, price_multiplier: 1.3, demand_multiplier: 1.6, rep_gate: 8, mob_tribute_rate: 0.0, preferred_drugs: ['ecstasy', 'marijuana', 'cocaine'], neighborhood: 'Leidseplein', description: 'Arts center turned club. Mixed crowd, steady demand.' },
  { name: 'Paradiso', city: 'amsterdam', venue_type: 'mid_club', spot_type: 'club', hierarchy_template: 'mid_club', open_hour: 21, close_hour: 5, heat_multiplier: 0.3, price_multiplier: 1.3, demand_multiplier: 1.5, rep_gate: 8, mob_tribute_rate: 0.0, preferred_drugs: ['ecstasy', 'marijuana', 'cocaine'], neighborhood: 'Leidseplein', description: 'Converted church. Historic venue. Quality crowd.' },
  // Strip clubs
  { name: 'Casa Rosso', city: 'amsterdam', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_top', open_hour: 20, close_hour: 3, heat_multiplier: 0.4, price_multiplier: 1.3, demand_multiplier: 1.3, rep_gate: 10, mob_tribute_rate: 0.10, preferred_drugs: ['cocaine', 'ecstasy', 'ghb'], neighborhood: 'Red Light District', description: 'Red Light institution. Tourist trap with real connections.' },
  { name: 'Banana Bar', city: 'amsterdam', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_mid', open_hour: 20, close_hour: 3, heat_multiplier: 0.5, price_multiplier: 1.1, demand_multiplier: 1.1, rep_gate: 5, mob_tribute_rate: 0.06, preferred_drugs: ['cocaine', 'ecstasy'], neighborhood: 'Red Light District', description: 'Notorious Red Light bar. Tourist and dealer mixing ground.' },
  // Daytime
  { name: "Dino's", city: 'amsterdam', venue_type: 'after_after_hours', spot_type: 'after_after_hours', hierarchy_template: 'after_after_hours', open_hour: 6, close_hour: 16, heat_multiplier: 0.15, price_multiplier: 1.5, demand_multiplier: 1.4, rep_gate: 25, mob_tribute_rate: 0.0, preferred_drugs: ['ecstasy', 'ketamine', 'ghb'], neighborhood: 'Rembrandtplein', description: 'The freaks last stop. When clubs close, Dinos opens. Legendary.' },
  { name: 'The Squat', city: 'amsterdam', venue_type: 'after_after_hours', spot_type: 'after_after_hours', hierarchy_template: 'after_after_hours', open_hour: 5, close_hour: 14, heat_multiplier: 0.1, price_multiplier: 1.4, demand_multiplier: 1.2, rep_gate: 20, mob_tribute_rate: 0.0, preferred_drugs: ['ecstasy', 'ketamine', 'marijuana'], neighborhood: 'Oost', description: 'Squatter party. Zero rules. Connection introduction goldmine.' },
  { name: 'Brown Cafe De Koe', city: 'amsterdam', venue_type: 'bar', spot_type: 'bar', hierarchy_template: 'bar_lounge', open_hour: 12, close_hour: 1, heat_multiplier: 0.5, price_multiplier: 1.1, demand_multiplier: 1.0, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'ecstasy', 'marijuana'], neighborhood: 'Jordaan', description: 'Traditional brown cafe. Locals only vibe. Good intel.' },
  { name: 'Albert Cuyp Corner', city: 'amsterdam', venue_type: 'bodega', spot_type: 'bodega', hierarchy_template: 'bodega', open_hour: 8, close_hour: 18, heat_multiplier: 0.6, price_multiplier: 0.95, demand_multiplier: 0.7, rep_gate: 3, mob_tribute_rate: 0.0, preferred_drugs: ['marijuana', 'ecstasy'], neighborhood: 'De Pijp', description: 'Market street corner. Daytime dealing among shoppers.' },
  { name: 'Febo', city: 'amsterdam', venue_type: 'diner', spot_type: 'diner', hierarchy_template: 'diner', open_hour: 0, close_hour: 0, heat_multiplier: 0.6, price_multiplier: 1.0, demand_multiplier: 0.5, rep_gate: 0, mob_tribute_rate: 0.0, preferred_drugs: ['marijuana', 'ecstasy', 'benzos'], neighborhood: 'Leidseplein', description: '24-hour automat. Dutch institution. Kroket from the wall at 4 AM. Everyone ends up here eventually.' },
  { name: 'Red Light Pawn', city: 'amsterdam', venue_type: 'diner', spot_type: 'pawn_shop', hierarchy_template: 'pawn_shop', open_hour: 10, close_hour: 20, heat_multiplier: 0.4, price_multiplier: 1.0, demand_multiplier: 0.5, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['benzos', 'cocaine'], neighborhood: 'Red Light District', description: 'Tourist-area pawn shop. Fence and connection point.' },
];

// ════════════════════════════════════════════════════════════
// MEDELLIN VENUES (6 nightlife + 5 daytime = 11)
// ════════════════════════════════════════════════════════════

export const MEDELLIN_VENUES: NamedVenueDef[] = [
  { name: 'Parque Lleras Social', city: 'medellin', venue_type: 'mega_club', spot_type: 'club', hierarchy_template: 'mega_club', open_hour: 22, close_hour: 6, heat_multiplier: 0.3, price_multiplier: 1.3, demand_multiplier: 1.7, rep_gate: 12, mob_tribute_rate: 0.15, preferred_drugs: ['cocaine', 'ecstasy', 'marijuana'], neighborhood: 'El Poblado', description: 'Parque Lleras nightlife center. La Oficina territory.' },
  { name: 'La Finca', city: 'medellin', venue_type: 'mid_club', spot_type: 'club', hierarchy_template: 'mid_club', open_hour: 22, close_hour: 4, heat_multiplier: 0.35, price_multiplier: 1.2, demand_multiplier: 1.4, rep_gate: 10, mob_tribute_rate: 0.10, preferred_drugs: ['cocaine', 'ecstasy'], neighborhood: 'Laureles', description: 'Farm-themed club. Local narco clientele.' },
  { name: "El Patron", city: 'medellin', venue_type: 'mid_club', spot_type: 'club', hierarchy_template: 'mid_club', open_hour: 22, close_hour: 4, heat_multiplier: 0.4, price_multiplier: 1.2, demand_multiplier: 1.3, rep_gate: 8, mob_tribute_rate: 0.10, preferred_drugs: ['cocaine', 'marijuana'], neighborhood: 'La Candelaria', description: 'Downtown club. Escobar nostalgia. Envigado crew.' },
  { name: 'Club Castilla', city: 'medellin', venue_type: 'mid_club', spot_type: 'club', hierarchy_template: 'mid_club', open_hour: 22, close_hour: 4, heat_multiplier: 0.4, price_multiplier: 1.1, demand_multiplier: 1.2, rep_gate: 5, mob_tribute_rate: 0.05, preferred_drugs: ['cocaine', 'ecstasy', 'marijuana'], neighborhood: 'Castilla', description: 'Working-class club. Good entry point to local scene.' },
  { name: 'Las Munecas', city: 'medellin', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_mid', open_hour: 18, close_hour: 4, heat_multiplier: 0.5, price_multiplier: 1.2, demand_multiplier: 1.2, rep_gate: 10, mob_tribute_rate: 0.10, preferred_drugs: ['cocaine', 'ecstasy'], neighborhood: 'El Poblado', description: 'Upscale strip club. Narco clientele. Good cocaine market.' },
  { name: 'La Cueva', city: 'medellin', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_low', open_hour: 18, close_hour: 4, heat_multiplier: 0.6, price_multiplier: 1.0, demand_multiplier: 1.0, rep_gate: 5, mob_tribute_rate: 0.05, preferred_drugs: ['cocaine', 'marijuana'], neighborhood: 'San Javier', description: 'Underground dive. Dangerous but connected.' },
  // Daytime
  { name: 'La Olla de Envigado', city: 'medellin', venue_type: 'trap_house', spot_type: 'trap_house', hierarchy_template: 'trap_house', open_hour: 0, close_hour: 0, heat_multiplier: 1.5, price_multiplier: 1.0, demand_multiplier: 1.6, rep_gate: 15, mob_tribute_rate: 0.15, preferred_drugs: ['cocaine'], neighborhood: 'Envigado', description: 'Envigado trap spot. La Oficina controlled. Volume dealing.' },
  { name: 'El Poblado Barbershop', city: 'medellin', venue_type: 'barbershop', spot_type: 'barbershop', hierarchy_template: 'barbershop', open_hour: 8, close_hour: 18, heat_multiplier: 0.3, price_multiplier: 1.0, demand_multiplier: 0.6, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana'], neighborhood: 'El Poblado', description: 'Upscale neighborhood barbershop. Connected to local crews.' },
  { name: 'Finca El Patron', city: 'medellin', venue_type: 'social_club', spot_type: 'social_club', hierarchy_template: 'social_club', org_id_ref: 'oficina', open_hour: 0, close_hour: 0, heat_multiplier: 0.1, price_multiplier: 1.3, demand_multiplier: 0.9, rep_gate: 35, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine'], neighborhood: 'Envigado', description: 'Former Escobar estate. La Oficina HQ. Invitation only.' },
  { name: "Mondongo's", city: 'medellin', venue_type: 'diner', spot_type: 'diner', hierarchy_template: 'diner', open_hour: 0, close_hour: 0, heat_multiplier: 0.6, price_multiplier: 1.0, demand_multiplier: 0.5, rep_gate: 0, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana'], neighborhood: 'Laureles', description: '24-hour Colombian comfort food. Bandeja paisa at midnight. Where deals start over aguardiente.' },
  { name: 'Plaza de Mercado', city: 'medellin', venue_type: 'diner', spot_type: 'swap_meet', hierarchy_template: 'bodega', open_hour: 6, close_hour: 16, heat_multiplier: 1.0, price_multiplier: 0.8, demand_multiplier: 0.6, rep_gate: 0, mob_tribute_rate: 0.0, preferred_drugs: ['marijuana', 'cocaine'], neighborhood: 'La Candelaria', description: 'Open market. High foot traffic. Street-level dealing.' },
  { name: 'Comuna 13 Corner', city: 'medellin', venue_type: 'bodega', spot_type: 'bodega', hierarchy_template: 'bodega', open_hour: 0, close_hour: 0, heat_multiplier: 0.6, price_multiplier: 0.9, demand_multiplier: 0.7, rep_gate: 3, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana'], neighborhood: 'San Javier', description: 'Comuna 13 corner store. Gang-controlled territory.' },
];

// ════════════════════════════════════════════════════════════
// TIJUANA VENUES (7 nightlife + 5 daytime = 12)
// ════════════════════════════════════════════════════════════

export const TIJUANA_VENUES: NamedVenueDef[] = [
  { name: 'Hong Kong', city: 'tijuana', venue_type: 'mega_club', spot_type: 'club', hierarchy_template: 'mega_club', open_hour: 22, close_hour: 6, heat_multiplier: 0.3, price_multiplier: 1.3, demand_multiplier: 1.7, rep_gate: 12, mob_tribute_rate: 0.15, preferred_drugs: ['cocaine', 'ecstasy', 'benzos', 'rohypnol'], neighborhood: 'Zona Norte', description: 'Notorious Tijuana mega-club. AFO territory. Everything goes.' },
  { name: 'Revolution Bar', city: 'tijuana', venue_type: 'mid_club', spot_type: 'club', hierarchy_template: 'mid_club', open_hour: 20, close_hour: 4, heat_multiplier: 0.4, price_multiplier: 1.2, demand_multiplier: 1.4, rep_gate: 8, mob_tribute_rate: 0.08, preferred_drugs: ['cocaine', 'ecstasy', 'benzos', 'rohypnol'], neighborhood: 'Zona Centro', description: 'Revolution Ave main bar. Tourist and narco mixing ground.' },
  { name: 'La Sexta', city: 'tijuana', venue_type: 'mid_club', spot_type: 'club', hierarchy_template: 'mid_club', open_hour: 22, close_hour: 4, heat_multiplier: 0.4, price_multiplier: 1.1, demand_multiplier: 1.3, rep_gate: 5, mob_tribute_rate: 0.05, preferred_drugs: ['cocaine', 'marijuana', 'benzos'], neighborhood: 'Zona Centro', description: 'Sixth Street scene. Border town nightlife.' },
  { name: 'Club Zona Rio', city: 'tijuana', venue_type: 'mid_club', spot_type: 'club', hierarchy_template: 'mid_club', open_hour: 22, close_hour: 4, heat_multiplier: 0.4, price_multiplier: 1.2, demand_multiplier: 1.3, rep_gate: 8, mob_tribute_rate: 0.05, preferred_drugs: ['ecstasy', 'cocaine'], neighborhood: 'Zona Río', description: 'Upscale area club. Professional narco clientele.' },
  { name: 'Adelita Bar', city: 'tijuana', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_top', open_hour: 18, close_hour: 6, heat_multiplier: 0.4, price_multiplier: 1.3, demand_multiplier: 1.5, rep_gate: 15, mob_tribute_rate: 0.12, preferred_drugs: ['cocaine', 'ecstasy', 'benzos', 'rohypnol'], neighborhood: 'Zona Norte', description: 'Zona Norte legend. AFO-connected. Everything available.' },
  { name: 'Chicago Club', city: 'tijuana', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_mid', open_hour: 18, close_hour: 4, heat_multiplier: 0.5, price_multiplier: 1.1, demand_multiplier: 1.2, rep_gate: 8, mob_tribute_rate: 0.08, preferred_drugs: ['cocaine', 'benzos', 'rohypnol'], neighborhood: 'Zona Norte', description: 'Zona Norte staple. Good volume cocaine/benzos market.' },
  { name: 'Las Chavelas', city: 'tijuana', venue_type: 'strip_joint', spot_type: 'strip_club', hierarchy_template: 'strip_club_low', open_hour: 16, close_hour: 4, heat_multiplier: 0.6, price_multiplier: 1.0, demand_multiplier: 1.0, rep_gate: 3, mob_tribute_rate: 0.05, preferred_drugs: ['cocaine', 'marijuana', 'benzos'], neighborhood: 'Zona Norte', description: 'Low-end dive. Easy entry. Tourist and local mix.' },
  // Daytime
  { name: 'Farmacia Popular', city: 'tijuana', venue_type: 'pharmacy', spot_type: 'pharmacy', hierarchy_template: 'pawn_shop', open_hour: 9, close_hour: 21, heat_multiplier: 0.3, price_multiplier: 0.9, demand_multiplier: 0.8, rep_gate: 0, mob_tribute_rate: 0.0, preferred_drugs: ['benzos', 'ketamine', 'steroids', 'rohypnol'], neighborhood: 'Zona Centro', description: 'Border pharmacy. No prescription needed. Pill paradise.' },
  { name: 'Otay Mesa Garage', city: 'tijuana', venue_type: 'auto_shop', spot_type: 'auto_shop', hierarchy_template: 'auto_shop', open_hour: 8, close_hour: 18, heat_multiplier: 0.2, price_multiplier: 1.0, demand_multiplier: 0.5, rep_gate: 10, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana'], neighborhood: 'Otay', description: 'Border garage. Tunnel entrances and hidden compartments.' },
  { name: 'Revolution Taco Stand', city: 'tijuana', venue_type: 'diner', spot_type: 'diner', hierarchy_template: 'diner', open_hour: 0, close_hour: 0, heat_multiplier: 0.6, price_multiplier: 1.0, demand_multiplier: 0.5, rep_gate: 0, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana', 'benzos'], neighborhood: 'Zona Centro', description: '24-hour taco stand. After-club dealing spot.' },
  { name: 'Narcojunior Car Lot', city: 'tijuana', venue_type: 'auto_shop', spot_type: 'auto_shop', hierarchy_template: 'auto_shop', org_id_ref: 'narcojuniors', open_hour: 8, close_hour: 18, heat_multiplier: 0.2, price_multiplier: 1.0, demand_multiplier: 0.5, rep_gate: 12, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine'], neighborhood: 'Zona Río', description: 'Rich kid car dealership. Narcojunior front business.' },
  { name: 'La Mesa Pool Hall', city: 'tijuana', venue_type: 'pool_hall', spot_type: 'pool_hall', hierarchy_template: 'pool_hall', open_hour: 12, close_hour: 2, heat_multiplier: 0.5, price_multiplier: 1.0, demand_multiplier: 0.8, rep_gate: 5, mob_tribute_rate: 0.0, preferred_drugs: ['cocaine', 'marijuana'], neighborhood: 'La Mesa', description: 'Pool hall in La Mesa. Cartel-adjacent hangout.' },
];

// ════════════════════════════════════════════════════════════
// ALL VENUES — indexed by city
// ════════════════════════════════════════════════════════════

export const ALL_NAMED_VENUES: Record<City, NamedVenueDef[]> = {
  new_york: NYC_VENUES,
  miami: MIAMI_VENUES,
  los_angeles: LA_VENUES,
  chicago: CHICAGO_VENUES,
  detroit: DETROIT_VENUES,
  houston: HOUSTON_VENUES,
  amsterdam: AMSTERDAM_VENUES,
  medellin: MEDELLIN_VENUES,
  tijuana: TIJUANA_VENUES,
};

// ════════════════════════════════════════════════════════════
// ORGANIZATIONS (27 total)
// ════════════════════════════════════════════════════════════

export interface OrgDef {
  short_name: string;
  name: string;
  city: City;
  org_type: 'cartel' | 'mafia' | 'gang' | 'network' | 'syndicate';
  hierarchy_style: 'vertical' | 'cell' | 'franchise' | 'loose';
  drug_focus: string[];
  territory: string[];
  rival_orgs: string[];
  tribute_rate: number;
  heat_tolerance: number;
}

export const ORGANIZATIONS: OrgDef[] = [
  // ── Source Cities ──────────────────────────────
  { short_name: 'dutch_israeli', name: 'Dutch-Israeli Network', city: 'amsterdam', org_type: 'network', hierarchy_style: 'cell', drug_focus: ['ecstasy'], territory: ['Red Light District', 'Leidseplein', 'Rembrandtplein'], rival_orgs: ['brabant_labs'], tribute_rate: 0.08, heat_tolerance: 60 },
  { short_name: 'brabant_labs', name: 'North Brabant Lab Collective', city: 'amsterdam', org_type: 'network', hierarchy_style: 'loose', drug_focus: ['ecstasy', 'ghb'], territory: ['Noord', 'Bijlmer'], rival_orgs: ['dutch_israeli'], tribute_rate: 0.05, heat_tolerance: 40 },
  { short_name: 'red_light_syndicate', name: 'Red Light Syndicate', city: 'amsterdam', org_type: 'syndicate', hierarchy_style: 'vertical', drug_focus: ['cocaine', 'ecstasy', 'ghb'], territory: ['Red Light District'], rival_orgs: [], tribute_rate: 0.10, heat_tolerance: 70 },
  { short_name: 'oficina', name: 'La Oficina de Envigado', city: 'medellin', org_type: 'cartel', hierarchy_style: 'vertical', drug_focus: ['cocaine'], territory: ['Envigado', 'El Poblado', 'La Candelaria'], rival_orgs: ['cali_network', 'norte_valle'], tribute_rate: 0.15, heat_tolerance: 80 },
  { short_name: 'cali_cartel', name: 'Cali Cartel', city: 'medellin', org_type: 'cartel', hierarchy_style: 'cell', drug_focus: ['cocaine'], territory: ['Laureles', 'Belén'], rival_orgs: ['oficina'], tribute_rate: 0.12, heat_tolerance: 70 },
  { short_name: 'norte_valle', name: 'Norte del Valle Cartel', city: 'medellin', org_type: 'cartel', hierarchy_style: 'vertical', drug_focus: ['cocaine'], territory: ['Castilla', 'Aranjuez'], rival_orgs: ['oficina', 'cali_network'], tribute_rate: 0.12, heat_tolerance: 75 },
  { short_name: 'afo', name: 'Arellano-Felix Organization', city: 'tijuana', org_type: 'cartel', hierarchy_style: 'vertical', drug_focus: ['cocaine', 'marijuana', 'benzos', 'rohypnol'], territory: ['Zona Norte', 'Zona Centro', 'Otay'], rival_orgs: ['narcojuniors'], tribute_rate: 0.15, heat_tolerance: 90 },
  { short_name: 'narcojuniors', name: 'Narcojunior Crew', city: 'tijuana', org_type: 'gang', hierarchy_style: 'loose', drug_focus: ['cocaine'], territory: ['Zona Río', 'Playas de Tijuana'], rival_orgs: ['afo'], tribute_rate: 0.08, heat_tolerance: 50 },
  { short_name: 'logan_heights', name: 'Logan Heights Gang', city: 'tijuana', org_type: 'gang', hierarchy_style: 'franchise', drug_focus: ['cocaine', 'marijuana'], territory: ['Colonia Libertad', 'Sánchez Taboada'], rival_orgs: [], tribute_rate: 0.06, heat_tolerance: 60 },

  // ── US Cities ──────────────────────────────────
  { short_name: 'gambino', name: 'Gambino Crime Family', city: 'new_york', org_type: 'mafia', hierarchy_style: 'vertical', drug_focus: ['cocaine'], territory: ['Little Italy', 'Brooklyn', 'Staten Island'], rival_orgs: ['genovese'], tribute_rate: 0.12, heat_tolerance: 70 },
  { short_name: 'genovese', name: 'Genovese Crime Family', city: 'new_york', org_type: 'mafia', hierarchy_style: 'vertical', drug_focus: ['cocaine'], territory: ['Harlem', 'Lower East Side'], rival_orgs: ['gambino'], tribute_rate: 0.12, heat_tolerance: 70 },
  { short_name: 'gatien_empire', name: 'Gatien Club Empire', city: 'new_york', org_type: 'network', hierarchy_style: 'franchise', drug_focus: ['ecstasy', 'ghb', 'ketamine'], territory: ['Chelsea', 'East Village'], rival_orgs: [], tribute_rate: 0.10, heat_tolerance: 50 },
  { short_name: 'paciello_crew', name: 'Paciello Crew', city: 'miami', org_type: 'syndicate', hierarchy_style: 'vertical', drug_focus: ['ecstasy', 'cocaine'], territory: ['South Beach'], rival_orgs: ['los_muchachos'], tribute_rate: 0.10, heat_tolerance: 60 },
  { short_name: 'los_muchachos', name: 'Los Muchachos', city: 'miami', org_type: 'gang', hierarchy_style: 'cell', drug_focus: ['cocaine'], territory: ['Little Havana', 'Hialeah'], rival_orgs: ['paciello_crew', 'shower_posse'], tribute_rate: 0.08, heat_tolerance: 70 },
  { short_name: 'shower_posse', name: 'Shower Posse', city: 'miami', org_type: 'gang', hierarchy_style: 'cell', drug_focus: ['cocaine', 'marijuana'], territory: ['Liberty City', 'Overtown'], rival_orgs: ['los_muchachos'], tribute_rate: 0.08, heat_tolerance: 80 },
  { short_name: 'rollin_60s', name: 'Rollin 60s Neighborhood Crips', city: 'los_angeles', org_type: 'gang', hierarchy_style: 'franchise', drug_focus: ['cocaine', 'marijuana', 'ecstasy'], territory: ['Hyde Park', 'Crenshaw', 'South Central'], rival_orgs: ['la_eme'], tribute_rate: 0.08, heat_tolerance: 80 },
  { short_name: 'la_eme', name: 'Mexican Mafia / La Eme', city: 'los_angeles', org_type: 'gang', hierarchy_style: 'franchise', drug_focus: ['cocaine', 'marijuana', 'benzos'], territory: ['South Central', 'Echo Park', 'Koreatown'], rival_orgs: [], tribute_rate: 0.10, heat_tolerance: 85 },
  { short_name: 'gd_nation', name: 'Gangster Disciples', city: 'chicago', org_type: 'gang', hierarchy_style: 'franchise', drug_focus: ['cocaine', 'marijuana'], territory: ['South Side', 'Englewood'], rival_orgs: ['vice_lords', 'latin_kings'], tribute_rate: 0.08, heat_tolerance: 80 },
  { short_name: 'vice_lords', name: 'Vice Lords', city: 'chicago', org_type: 'gang', hierarchy_style: 'franchise', drug_focus: ['cocaine', 'marijuana'], territory: ['West Side', 'Humboldt Park'], rival_orgs: ['gd_nation', 'latin_kings'], tribute_rate: 0.08, heat_tolerance: 80 },
  { short_name: 'latin_kings', name: 'Latin Kings', city: 'chicago', org_type: 'gang', hierarchy_style: 'vertical', drug_focus: ['cocaine', 'marijuana', 'benzos'], territory: ['Pilsen', 'Humboldt Park', 'Logan Square'], rival_orgs: ['gd_nation', 'vice_lords'], tribute_rate: 0.08, heat_tolerance: 75 },
  { short_name: 'bmf', name: 'Black Mafia Family', city: 'detroit', org_type: 'syndicate', hierarchy_style: 'vertical', drug_focus: ['cocaine'], territory: ['Southwest', 'Midtown', 'Eastern Market'], rival_orgs: ['ybi'], tribute_rate: 0.12, heat_tolerance: 70 },
  { short_name: 'ybi', name: 'Young Boys Inc', city: 'detroit', org_type: 'gang', hierarchy_style: 'franchise', drug_focus: ['cocaine'], territory: ['Brightmoor', 'Hamtramck'], rival_orgs: ['bmf', 'chambers'], tribute_rate: 0.08, heat_tolerance: 75 },
  { short_name: 'chambers', name: 'Chambers Brothers Network', city: 'detroit', org_type: 'network', hierarchy_style: 'franchise', drug_focus: ['cocaine'], territory: ['Corktown', 'Mexicantown'], rival_orgs: ['ybi'], tribute_rate: 0.06, heat_tolerance: 65 },
  { short_name: 'gulf_pipeline', name: 'Gulf Cartel Pipeline', city: 'houston', org_type: 'cartel', hierarchy_style: 'cell', drug_focus: ['cocaine', 'marijuana'], territory: ['East End', 'Fifth Ward'], rival_orgs: [], tribute_rate: 0.12, heat_tolerance: 75 },
  { short_name: 'fifth_ward_boyz', name: '5th Ward Boyz', city: 'houston', org_type: 'gang', hierarchy_style: 'loose', drug_focus: ['cocaine', 'benzos'], territory: ['Fifth Ward', 'Acres Homes'], rival_orgs: ['sw_choppers'], tribute_rate: 0.06, heat_tolerance: 70 },
  { short_name: 'sw_choppers', name: 'Southwest Chopper Boys', city: 'houston', org_type: 'network', hierarchy_style: 'loose', drug_focus: ['benzos', 'marijuana'], territory: ['Third Ward', 'Montrose'], rival_orgs: ['fifth_ward_boyz'], tribute_rate: 0.05, heat_tolerance: 50 },
];

// ════════════════════════════════════════════════════════════
// PILL STAMPS (Amsterdam ecstasy branding — 10 stamps)
// ════════════════════════════════════════════════════════════

export interface PillStampDef {
  stamp_name: string;
  label: string;
  quality_tier: 'standard' | 'high' | 'premium';
  price_modifier: number;
  rep_bonus: number;
  rarity: number;
  lab_org_ref: string;  // short_name of producing org
}

export const PILL_STAMPS: PillStampDef[] = [
  { stamp_name: 'white_dove', label: 'White Dove', quality_tier: 'premium', price_modifier: 1.30, rep_bonus: 0.15, rarity: 0.8, lab_org_ref: 'dutch_israeli' },
  { stamp_name: 'mitsubishi', label: 'Mitsubishi', quality_tier: 'high', price_modifier: 1.20, rep_bonus: 0.10, rarity: 1.0, lab_org_ref: 'brabant_labs' },
  { stamp_name: 'rolex', label: 'Rolex', quality_tier: 'premium', price_modifier: 1.25, rep_bonus: 0.12, rarity: 0.7, lab_org_ref: 'dutch_israeli' },
  { stamp_name: 'superman', label: 'Superman', quality_tier: 'standard', price_modifier: 1.10, rep_bonus: 0.05, rarity: 1.2, lab_org_ref: 'brabant_labs' },
  { stamp_name: 'playboy', label: 'Playboy Bunny', quality_tier: 'standard', price_modifier: 1.05, rep_bonus: 0.03, rarity: 1.3, lab_org_ref: 'brabant_labs' },
  { stamp_name: 'euro_sign', label: 'Euro Sign', quality_tier: 'high', price_modifier: 1.15, rep_bonus: 0.08, rarity: 1.0, lab_org_ref: 'dutch_israeli' },
  { stamp_name: 'calvin_klein', label: 'Calvin Klein', quality_tier: 'high', price_modifier: 1.20, rep_bonus: 0.10, rarity: 0.9, lab_org_ref: 'dutch_israeli' },
  { stamp_name: 'smiley_face', label: 'Smiley Face', quality_tier: 'standard', price_modifier: 1.00, rep_bonus: 0.02, rarity: 1.5, lab_org_ref: 'brabant_labs' },
  { stamp_name: 'blue_dolphin', label: 'Blue Dolphin', quality_tier: 'standard', price_modifier: 1.05, rep_bonus: 0.03, rarity: 1.2, lab_org_ref: 'brabant_labs' },
  { stamp_name: 'versace', label: 'Versace', quality_tier: 'premium', price_modifier: 1.30, rep_bonus: 0.15, rarity: 0.6, lab_org_ref: 'dutch_israeli' },
];

// ════════════════════════════════════════════════════════════
// OPERATING HOURS BY VENUE TYPE
// ════════════════════════════════════════════════════════════

export interface OperatingHoursConfig {
  open: number;   // hour 0-23
  close: number;  // hour 0-23, wraps midnight
  is_24h: boolean;
  peak_hours: [number, number]; // best dealing window
}

/** Default operating hours by venue type (individual venues override via open_hour/close_hour) */
export const DEFAULT_OPERATING_HOURS: Record<string, OperatingHoursConfig> = {
  mega_club:        { open: 22, close: 6, is_24h: false, peak_hours: [0, 4] },
  mid_club:         { open: 22, close: 4, is_24h: false, peak_hours: [23, 3] },
  strip_club_top:   { open: 18, close: 4, is_24h: false, peak_hours: [22, 2] },
  strip_club_mid:   { open: 18, close: 4, is_24h: false, peak_hours: [22, 2] },
  strip_club_low:   { open: 18, close: 4, is_24h: false, peak_hours: [21, 1] },
  after_hours:      { open: 2, close: 10, is_24h: false, peak_hours: [3, 7] },
  after_after_hours: { open: 6, close: 16, is_24h: false, peak_hours: [7, 12] },
  coffee_shop:      { open: 10, close: 0, is_24h: false, peak_hours: [14, 18] },
  bar:              { open: 16, close: 4, is_24h: false, peak_hours: [21, 1] },
  barbershop:       { open: 8, close: 18, is_24h: false, peak_hours: [10, 14] },
  bodega:           { open: 0, close: 0, is_24h: true, peak_hours: [18, 22] },
  auto_shop:        { open: 8, close: 18, is_24h: false, peak_hours: [10, 15] },
  pool_hall:        { open: 12, close: 2, is_24h: false, peak_hours: [20, 0] },
  social_club:      { open: 0, close: 0, is_24h: true, peak_hours: [14, 22] },
  trap_house:       { open: 0, close: 0, is_24h: true, peak_hours: [20, 4] },
  party_store:      { open: 0, close: 0, is_24h: true, peak_hours: [16, 22] },
  pawn_shop:        { open: 9, close: 19, is_24h: false, peak_hours: [11, 15] },
  recording_studio: { open: 12, close: 0, is_24h: false, peak_hours: [18, 23] },
  diner:            { open: 0, close: 0, is_24h: true, peak_hours: [2, 6] },
  pharmacy:         { open: 9, close: 21, is_24h: false, peak_hours: [10, 14] },
  car_wash:         { open: 8, close: 20, is_24h: false, peak_hours: [10, 14] },
  swap_meet:        { open: 8, close: 17, is_24h: false, peak_hours: [10, 14] },
  basketball_court: { open: 8, close: 22, is_24h: false, peak_hours: [16, 20] },
  check_casher:     { open: 8, close: 20, is_24h: false, peak_hours: [10, 14] },
};

// ════════════════════════════════════════════════════════════
// HEAT REDUCTION MULTIPLIERS (front businesses)
// ════════════════════════════════════════════════════════════

export const FRONT_BUSINESS_HEAT_REDUCTION: Record<string, number> = {
  barbershop: 0.3,
  auto_shop: 0.2,
  bodega: 0.6,
  social_club: 0.1,
  trap_house: 1.5,
  pawn_shop: 0.4,
  car_wash: 0.3,
  pool_hall: 0.5,
  coffee_shop: 0.05,
  pharmacy: 0.3,
  recording_studio: 0.3,
  diner: 0.6,
  check_casher: 0.4,
};

// ════════════════════════════════════════════════════════════
// MARATHON VENUE CONFIG
// ════════════════════════════════════════════════════════════

export interface MarathonConfig {
  venue_name: string;
  city: City;
  day_of_week: string;
  normal_close: number;
  marathon_close: number;
  dawn_premium: number;        // price multiplier after normal close hour
}

export const MARATHON_VENUES: MarathonConfig[] = [
  { venue_name: 'The Tunnel', city: 'new_york', day_of_week: 'sunday', normal_close: 6, marathon_close: 13, dawn_premium: 1.3 },
  { venue_name: 'RoXY', city: 'amsterdam', day_of_week: 'saturday', normal_close: 6, marathon_close: 12, dawn_premium: 1.4 },
  { venue_name: 'The Packard', city: 'detroit', day_of_week: 'saturday', normal_close: 6, marathon_close: 10, dawn_premium: 1.2 },
  { venue_name: 'Crobar', city: 'chicago', day_of_week: 'saturday', normal_close: 5, marathon_close: 8, dawn_premium: 1.2 },
  { venue_name: 'Amnesia', city: 'miami', day_of_week: 'friday', normal_close: 6, marathon_close: 10, dawn_premium: 1.3 },
];

// ════════════════════════════════════════════════════════════
// VENUE UTILITY HELPERS
// ════════════════════════════════════════════════════════════

/** Check if a venue is open at the given hour (0-23). Handles midnight wrapping. */
export function isVenueOpen(openHour: number, closeHour: number, currentHour: number, is24h: boolean): boolean {
  if (is24h || (openHour === 0 && closeHour === 0)) return true;
  if (openHour < closeHour) {
    return currentHour >= openHour && currentHour < closeHour;
  }
  // Wraps midnight (e.g., 22→6)
  return currentHour >= openHour || currentHour < closeHour;
}

/** Get the total number of agents that a venue hierarchy template will spawn */
export function getTemplateAgentCount(templateName: string): number {
  const template = VENUE_HIERARCHY_TEMPLATES[templateName];
  if (!template) return 0;
  return template.reduce((sum, t) => sum + t.count, 0);
}

/** Get total agents across all named venues */
export function getTotalNewAgentCount(): number {
  let total = 0;
  for (const venues of Object.values(ALL_NAMED_VENUES)) {
    for (const v of venues) {
      total += getTemplateAgentCount(v.hierarchy_template);
    }
  }
  return total;
}
