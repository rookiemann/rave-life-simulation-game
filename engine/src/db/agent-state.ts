/**
 * Typed agent state helpers.
 *
 * Replaces scattered JSON.parse(agent_state) with typed parse/stringify.
 * Migration is incremental — files can adopt these helpers one at a time.
 */

// ── Law Enforcement Types ─────────────────────────────────

export type CopRank =
  | 'beat_cop' | 'detective' | 'lead_detective' | 'chief'
  | 'undercover'
  | 'dea_agent' | 'dea_case_agent' | 'dea_field_agent' | 'dea_undercover' | 'dea_director'
  | 'interpol_coordinator' | 'interpol_liaison' | 'interpol_undercover'
  | 'ia_investigator'
  | 'parole_officer';

export type CopAttitude = 'by_the_book' | 'ambitious' | 'corrupt' | 'sympathetic';

export type CopDepartment = 'municipal' | 'dea' | 'interpol' | 'internal_affairs';

// ── State Interfaces ──────────────────────────────────────

export interface CopState {
  // Existing fields
  case_strength?: number;
  active_case_target?: string | null;
  warrant_active?: boolean;
  warrant_target?: string | null;
  warrant_issued_at?: number | null;
  patrol_city?: string;
  investigating?: boolean;
  last_action_tick?: number;

  // Phase 3: Law enforcement hierarchy
  rank?: CopRank;
  attitude?: CopAttitude;
  department?: CopDepartment;
  ia_heat?: number;              // 0-100, IA pressure on this cop
  corruption_level?: number;     // 0-100, how dirty
  handler_id?: string | null;    // undercover's handler agent
  cover_identity?: string | null; // undercover fake role
  cover_intact?: boolean;        // undercover cover status
  cross_city?: boolean;          // can operate across cities

  // Parole officer fields
  supervised_player_id?: string | null;  // player this PO is assigned to
  strictness?: number;                    // 0-100, how strict (trait-derived)
  fondness?: number;                      // 0-100, how much PO likes the player
  supervision_type?: 'probation' | 'supervised_release'; // what kind of supervision
  supervision_ends?: number | null;       // timestamp when supervision ends
  last_check_in_tick?: number;            // last tick PO checked on player
  bribed?: boolean;                       // has PO been successfully bribed
  total_reports_filed?: number;           // how many reports PO has filed
}

export interface SupplierState {
  drug_focus?: string;
  markup?: number;
  reliability?: number;
  restock_tick?: number;
  supply_city?: string;
}

export interface DealerState {
  drug_focus?: string;
  dealer_rank?: number;
  inventory?: number;
  territory_spots?: string[];
}

export interface LawyerState {
  skill_level?: number;
  retainer_fee?: number;
  cases_won?: number;
  speciality?: string;
}

export interface GirlfriendState {
  archetype?: string;
  mood?: number;
  drama_level?: number;
  jealousy?: number;
}

export interface HitmanState {
  active_contract?: string | null;
  kills?: number;
  reputation?: number;
}

export interface CompanionState {
  skill?: number;
  task?: string;
  loyalty?: number;
}

export interface VenueAgentState {
  role: 'venue_owner' | 'venue_manager' | 'promoter' | 'bartender' |
        'house_mom' | 'dj' | 'bouncer' | 'dancer' | 'security' | 'budtender';
  venue_id: string;
  venue_name: string;
  org_id?: string;
  org_rank?: string;
  connection_tier_value: number; // 1-5
  shift: 'day' | 'night' | 'all';
  dealing_tolerance: number;    // 0-100
  bribable: boolean;
  bribe_rate?: number;
  intel_quality: number;        // 0-10
}

export interface OrgAgentState {
  org_id: string;
  org_name: string;
  org_rank: 'boss' | 'underboss' | 'lieutenant' | 'enforcer' | 'soldier' |
            'runner' | 'courier' | 'operator' | 'associate';
  reports_to?: string;
  territory: string[];
  drug_focus: string[];
  tribute_rate?: number;
}

export interface TrapHouseAgentState {
  role: 'trap_boss' | 'pitcher' | 'steerer' | 'lookout' | 'runner' | 'stash_catcher';
  trap_venue_id: string;
  shift: 'day' | 'night' | 'all';
  drug_focus: string[];
}

export interface FrontBusinessAgentState {
  role: 'owner' | 'barber' | 'mechanic' | 'clerk' | 'regular';
  venue_id: string;
  venue_name: string;
  legit_cover: string;         // 'barbershop', 'auto_shop', etc.
  connection_tier_value: number;
  dealing_tolerance: number;
  heat_reduction: number;      // multiplier (e.g. 0.3 for barbershop)
}

export interface GenericAgentState {
  [key: string]: any;
}

// ── Helpers ───────────────────────────────────────────────

/** Parse agent_state JSON with type safety. Returns empty object if null/undefined. */
export function getAgentState<T = GenericAgentState>(agent: { agent_state: string | null }): T {
  if (!agent.agent_state) return {} as T;
  return JSON.parse(agent.agent_state) as T;
}

/** Stringify agent state for storage. */
export function setAgentState<T>(state: T): string {
  return JSON.stringify(state);
}
