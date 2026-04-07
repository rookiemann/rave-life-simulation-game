/**
 * Prison Sim TypeScript interfaces — matches sql/008-prison-sim.sql.
 */

import type { FacilityType, TimeBlock, PrisonLocation, RelationshipStage, PrisonSkillName } from './config.js';

// ── Facility ────────────────────────────────────────────────

export interface PrisonFacility {
  id: string;
  city: string;
  name: string;
  facility_type: FacilityType;
  capacity: number;
  corruption_level: number;
  violence_level: number;
  contraband_flow: number;
  visiting_frequency_days: number;
  drug_testing: boolean;
  created_at: Date;
}

// ── Inmate (player in facility) ─────────────────────────────

export type InmateStatus = 'active' | 'released' | 'transferred' | 'dead';
export type PhoneTier = 'payphone' | 'commissary' | 'smuggled';

export interface PrisonInmate {
  id: string;
  player_id: string;
  facility_id: string;
  case_id: string | null;
  admitted_at: Date;
  release_at: Date | null;
  status: InmateStatus;
  phone_tier: PhoneTier;
  sms_remaining: number;
  sms_max: number;
  commissary_balance: number;
  protection_level: number;
  cell_block: string;
  current_location: PrisonLocation;
  incident_count: number;
  good_behavior_days: number;
  total_days_served: number;
  is_shot_caller: boolean;
  created_at: Date;
  updated_at: Date;
}

// ── Prison Agent (NPC) ─────────────────────────────────────

export type PrisonAgentRole = 'inmate' | 'guard' | 'shot_caller' | 'jailhouse_lawyer'
  | 'smuggler' | 'cook' | 'enforcer' | 'connected_inmate';

export interface PrisonAgent {
  id: string;
  facility_id: string;
  name: string;
  role: PrisonAgentRole;
  personality: string | null;
  backstory: string | null;
  connection_city: string | null;
  connection_drug: string | null;
  connection_tier: number;
  crew_potential: boolean;
  crew_role: string | null;
  skill_teaches: PrisonSkillName | null;
  is_corrupt: boolean;
  bribe_cost: number;
  shakedown_rate: number;
  release_day: number | null;
  status: 'active' | 'released' | 'transferred' | 'dead';
  created_at: Date;
}

// ── Relationship ────────────────────────────────────────────

export interface PrisonRelationship {
  id: string;
  inmate_id: string;
  agent_id: string;
  stage: RelationshipStage;
  trust: number;
  total_interactions: number;
  favors_given: number;
  favors_received: number;
  last_interaction: Date | null;
  intro_unlocked: boolean;
  skill_unlocked: boolean;
  crew_offered: boolean;
  created_at: Date;
  updated_at: Date;
}

// ── Skill ───────────────────────────────────────────────────

export interface PrisonSkill {
  id: string;
  player_id: string;
  skill_name: PrisonSkillName;
  level: number;
  xp: number;
  xp_next_level: number;
  source_facility: string | null;
  created_at: Date;
  updated_at: Date;
}

// ── Economy Transaction ─────────────────────────────────────

export type PrisonTransactionType = 'buy_commissary' | 'sell_contraband' | 'buy_contraband'
  | 'bribe_guard' | 'protection_payment' | 'favor_exchange'
  | 'gambling' | 'trade' | 'phone_purchase';

export interface PrisonEconomyTx {
  id: string;
  inmate_id: string;
  transaction_type: PrisonTransactionType;
  counterparty_id: string | null;
  amount: number;
  item: string | null;
  created_at: Date;
}

// ── Event ───────────────────────────────────────────────────

export type PrisonEventType = 'shakedown' | 'fight' | 'stabbing' | 'riot' | 'lockdown'
  | 'contraband_found' | 'phone_confiscated' | 'guard_change'
  | 'new_inmate_arrival' | 'inmate_release' | 'court_bus_encounter'
  | 'visitor' | 'infirmary' | 'drug_test' | 'transfer'
  | 'shot_caller_challenge' | 'protection_failure'
  | 'good_behavior_bonus' | 'sentence_reduction';

export type EventSeverity = 'minor' | 'moderate' | 'major' | 'critical';

export interface PrisonEvent {
  id: string;
  inmate_id: string;
  facility_id: string;
  event_type: PrisonEventType;
  severity: EventSeverity;
  description: string | null;
  outcome: string | null;
  affected_relationships: string | null; // JSON
  xp_gained: string | null;             // JSON
  commissary_delta: number;
  created_at: Date;
}

// ── Daily Choice ────────────────────────────────────────────

export interface PrisonDailyChoice {
  id: string;
  inmate_id: string;
  game_day: number;
  time_block: TimeBlock;
  location_chosen: PrisonLocation;
  activity: string | null;
  agent_interacted: string | null;
  xp_gained: string | null;
  event_triggered: string | null;
  created_at: Date;
}

// ── Visitor ─────────────────────────────────────────────────

export type VisitorType = 'lawyer' | 'girlfriend' | 'crew' | 'family' | 'connection' | 'unknown';

export interface PrisonVisitor {
  id: string;
  inmate_id: string;
  visitor_type: VisitorType;
  visitor_agent_id: string | null;
  visitor_name: string | null;
  scheduled_day: number;
  completed: boolean;
  smuggle_attempt: boolean;
  smuggle_success: boolean | null;
  smuggle_item: string | null;
  outcome: string | null;
  created_at: Date;
}
