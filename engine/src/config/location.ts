/**
 * Location System Config
 * Players exist at specific locations: street, home, venue, spot, stash_house, traveling, offline.
 * Each location type has different visibility, encounter, and discovery modifiers.
 */

export type LocationType = 'street' | 'home' | 'venue' | 'spot' | 'stash_house' | 'traveling' | 'offline';

export const LOCATION_VISIBILITY: Record<LocationType, {
  cop_visibility: number;           // multiplier on case building speed
  rival_encounter_rate: number;     // multiplier on encounter chance
  robbery_vulnerability: number;    // multiplier on robbery chance
  connection_discovery_mult: number; // multiplier on finding new connects
}> = {
  street:      { cop_visibility: 1.0, rival_encounter_rate: 1.0, robbery_vulnerability: 1.0, connection_discovery_mult: 1.0 },
  home:        { cop_visibility: 0.2, rival_encounter_rate: 0.05, robbery_vulnerability: 0.3, connection_discovery_mult: 0.0 },
  venue:       { cop_visibility: 0.5, rival_encounter_rate: 0.3, robbery_vulnerability: 0.1, connection_discovery_mult: 2.0 },
  spot:        { cop_visibility: 0.8, rival_encounter_rate: 0.7, robbery_vulnerability: 0.6, connection_discovery_mult: 0.5 },
  stash_house: { cop_visibility: 0.1, rival_encounter_rate: 0.02, robbery_vulnerability: 0.15, connection_discovery_mult: 0.0 },
  traveling:   { cop_visibility: 0.4, rival_encounter_rate: 0.0, robbery_vulnerability: 0.0, connection_discovery_mult: 0.0 },
  offline:     { cop_visibility: 0.1, rival_encounter_rate: 0.0, robbery_vulnerability: 0.0, connection_discovery_mult: 0.0 },
};

export const LOCATION_CONFIG = {
  auto_street_after_idle_ticks: 12,  // 6 min idle at venue/spot -> back to street
  home_heat_decay_bonus: 1.3,        // 30% faster heat decay at home
};

export const CO_LOCATION_BONUSES: Record<string, {
  robbery_reduction: number;      // multiplier on robbery chance (0.5 = -50%)
  cop_visibility_reduction: number; // multiplier on cop visibility (0.7 = -30%)
  delegation_boost: number;       // multiplier on crew delegation efficiency (1.2 = +20%)
}> = {
  home:        { robbery_reduction: 0.50, cop_visibility_reduction: 0.70, delegation_boost: 1.20 },
  stash_house: { robbery_reduction: 0.50, cop_visibility_reduction: 0.70, delegation_boost: 1.20 },
  venue:       { robbery_reduction: 0.60, cop_visibility_reduction: 0.80, delegation_boost: 1.15 },
  street:      { robbery_reduction: 0.70, cop_visibility_reduction: 0.85, delegation_boost: 1.10 },
  spot:        { robbery_reduction: 0.65, cop_visibility_reduction: 0.80, delegation_boost: 1.15 },
};
