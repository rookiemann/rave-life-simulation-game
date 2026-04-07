/**
 * TypeScript interfaces for all rave_life SQLite tables.
 * All PKs are CHAR(36) UUIDs.
 */

export type PlayerStatus = 'active' | 'in_jail' | 'in_prison' | 'probation' | 'dead';
export type PlayerMode = 'business' | 'party';
export type DrugFocus = 'ecstasy' | 'cocaine' | 'marijuana';
export type DrugType = 'ecstasy' | 'cocaine' | 'marijuana' | 'ghb' | 'ketamine' | 'benzos' | 'steroids' | 'rohypnol';
export type LifestyleTierEnum = 'homeless' | 'crash_pad' | 'studio' | 'apartment' | 'condo' | 'penthouse';
export type AgentTypeEnum = 'cop' | 'snitch' | 'girlfriend' | 'lawyer' | 'supplier' | 'family' | 'companion' | 'crew_member' | 'hitman' | 'chemical_supplier' | 'corrupt_vet' | 'corrupt_doctor' | 'crime_boss';
export type AgentStatus = 'active' | 'arrested' | 'dead' | 'flipped' | 'inactive';
export type ConnectionStatus = 'active' | 'cold' | 'burned' | 'lost';
export type CrewRole = 'muscle' | 'runner' | 'lookout' | 'money_handler' | 'fixer' | 'manager' | 'companion';
export type CrewStatus = 'active' | 'arrested' | 'dead' | 'flipped' | 'quit';
export type EventTrigger = 'cron' | 'scheduled' | 'reactive';
export type EventPriority = 'urgent' | 'high' | 'normal' | 'background';
export type EventStatus = 'pending' | 'processing' | 'complete' | 'failed';
export type ChargeType = 'possession' | 'distribution' | 'conspiracy' | 'racketeering';
export type ChargeSeverity = 'misdemeanor' | 'felony' | 'federal';
export type CaseStage = 'arraignment' | 'pre_trial' | 'trial' | 'resolved';
export type CaseOutcome = 'dismissed' | 'probation' | 'convicted' | 'plea_deal';
export type FactionStatus = 'neutral' | 'allied' | 'hostile' | 'ambassador';
export type SpotTypeEnum =
  | 'street_corner' | 'park' | 'club' | 'rave' | 'strip_club' | 'house_party'
  | 'after_party' | 'bar' | 'diner' | 'motel' | 'warehouse_rave'
  // Venue expansion types
  | 'after_after_hours' | 'barbershop' | 'bodega' | 'auto_shop' | 'pool_hall'
  | 'social_club' | 'car_wash' | 'pawn_shop' | 'recording_studio' | 'swap_meet'
  | 'trap_house' | 'party_store' | 'coffee_shop' | 'pharmacy' | 'basketball_court'
  | 'check_casher';
export type SpotOwnerType = 'world' | 'player' | 'rival';
export type SpotVisibility = 'public' | 'known' | 'hidden' | 'temporary';
export type SpotStatus = 'active' | 'closed' | 'raided' | 'temporary';
export type TransactionAction = 'buy' | 'sell';
export type ShippingMethod = 'usps' | 'fedex' | 'courier' | 'freelance';
export type ShippingStatus = 'in_transit' | 'delivered' | 'intercepted' | 'lost';
export type TravelMethod = 'drive' | 'fly';
export type TravelStatus = 'in_transit' | 'arrived' | 'cancelled';
export type HitStatus = 'pending' | 'in_progress' | 'success' | 'failed' | 'aborted';
export type AssetCategory = 'communication' | 'vehicle' | 'real_estate' | 'status_item' | 'luxury' | 'investment' | 'equipment' | 'document';
export type AssetOwnershipStatus = 'owned' | 'seized' | 'destroyed' | 'sold';
export type PaidWith = 'dirty' | 'clean' | 'mixed';
export type IntelCategory = 'drug_market' | 'asset_opportunity' | 'people_movement' | 'cop_activity' | 'event_intel' | 'property_listing';

export type PlayerRelationshipStatus = 'stranger' | 'acquaintance' | 'associate' | 'partner' | 'rival' | 'enemy';

export type PlayerRole = 'human' | 'ai_dealer' | 'companion' | 'girlfriend';

export type PlayerMemoryEventType =
  | 'first_meeting' | 'co_located' | 'shared_turf'
  | 'good_business' | 'territory_respect' | 'price_undercut'
  | 'snitch_on_player' | 'betrayal' | 'witnessed_arrest'
  | 'helped_when_broke'
  | 'territory_steal'
  | 'friendly_approach' | 'cautious_approach' | 'hostile_approach'
  // Companion-boss relationship events
  | 'boss_funded' | 'boss_neglected' | 'successful_mission' | 'failed_mission'
  | 'boss_bailed_out' | 'left_in_jail' | 'inventory_handoff' | 'overworked';

// ── Unified Connection System ─────────────────────────────

export type ConnectionType =
  | 'supplier' | 'buyer' | 'crew' | 'lawyer' | 'cop' | 'corrupt_cop'
  | 'girlfriend' | 'hitman' | 'snitch' | 'family' | 'companion'
  | 'parole_officer' | 'public_defender' | 'informant' | 'civilian'
  | 'chemical_supplier' | 'corrupt_vet' | 'corrupt_doctor';

export type EntityType = 'player' | 'agent';

export type ConnectionFormation =
  | 'registration' | 'tier_up' | 'introduction' | 'proximity'
  | 'reputation' | 'ear_surfaced' | 'forced' | 'manual' | 'companion'
  | 'cold_approach';

export type UnifiedConnectionStatus = 'active' | 'cold' | 'burned' | 'lost' | 'dormant';

export type ConnectionMemoryEventType =
  | 'introduction_given' | 'introduction_received' | 'introduction_vouched'
  | 'vouch_broken' | 'connection_bypassed' | 'good_deal' | 'bad_deal'
  | 'trust_built' | 'trust_broken' | 'arrested_together' | 'bailed_out'
  | 'snitched_on' | 'protected' | 'betrayed' | 'first_contact'
  | 'formation' | 'reputation_boost' | 'forced_assignment';

export interface Connection {
  id: string;
  entity_a_id: string;
  entity_a_type: EntityType;
  entity_b_id: string;
  entity_b_type: EntityType;
  connection_type: ConnectionType;
  city: string;
  trust_score: number;
  status: UnifiedConnectionStatus;
  introduced_by: string | null;
  formation_type: ConnectionFormation;
  metadata: string | null;  // JSON
  last_interaction: Date | null;
  total_interactions: number;
  created_at: Date;
}

export interface ConnectionMemory {
  id: string;
  connection_id: string;
  event_type: ConnectionMemoryEventType;
  content: string;
  trust_delta: number;
  importance: number;
  is_traumatic: boolean;
  actor_id: string | null;
  city: string | null;
  created_at: Date;
}

// ── Players ───────────────────────────────────────────────

export interface Player {
  id: string;
  username: string;
  street_name: string | null;
  created_at: Date;
  last_active: Date;
  status: PlayerStatus;
  player_mode: PlayerMode;
  mode_changed_at: Date | null;
  city: string | null;
  starting_city: string | null;
  drug_focus: DrugFocus | null;
  companion_id: string | null;
  current_spot_id: string | null;
  lifestyle_tier: LifestyleTierEnum;
  lifestyle_paid_until: Date | null;
  lifestyle_streak: number;
  cash_dirty: number;
  cash_clean: number;
  commissary_balance: number;
  protection_level: number;
  heat: number;
  addiction_level: number;
  ghb_leverage: number;
  street_reputation: number;
  social_reputation: number;
  prison_sentence_ends: Date | null;
  prison_type: 'jail' | 'prison' | null;
  active_case_id: string | null;
  total_convictions: number;
  probation_ends: Date | null;
  is_alive: boolean;
  death_cause: string | null;
  death_at: Date | null;
  intro_complete: boolean;
  hunger: number;
  last_ate_at: Date | null;
  last_action_at: Date | null;
  housing_source?: 'rented' | 'owned' | 'homeless' | 'hotel';
  rent_debt?: number;
  missed_rent_weeks?: number;
  living_in_asset_id?: string | null;
  po_agent_id?: string | null;
  is_ai_dealer?: number;
  player_role?: PlayerRole;
  boss_player_id?: string | null;
  companion_player_id?: string | null;
  lineage_id?: string | null;
  ai_state?: string | null;
  companion_status?: 'with_boss' | 'deployed' | 'traveling';
  companion_deployed_city?: string | null;
  companion_mission?: 'scout' | 'sell' | 'connect' | null;
  companion_deployed_at?: Date | null;
  // D9: Mode transition
  mode_transition_until?: Date | null;
  // D11: Rehab tracking
  rehab_count?: number;
  rehab_last_at?: Date | null;
  rehab_addiction_before?: number | null;
  // D12: Diplomatic pouch scrutiny
  customs_scrutiny_pct?: number;
  customs_last_shipment_at?: Date | null;
  customs_runs_30d?: number;
  // Smuggling pattern recognition
  smuggle_carry_runs?: number;           // Total body-carry runs (escalates risk)
  smuggle_carry_last_at?: Date | null;   // Last carry attempt (for decay)
  // D13: Early game protection
  companion_recovered?: number;
  street_hustle_last?: Date | null;
  // D1: Snitch investigation
  investigating_snitch_id?: string | null;
  snitch_investigation_started_at?: Date | null;
  // D2: Territory tax
  tax_collection_last?: Date | null;
  // D20: Lay-low
  lay_low_until?: Date | null;
  lay_low_messages_sent?: number;
  // Offensive action tracking
  offensive_heat?: number;
  last_offensive_action?: Date | null;
  offensive_action_count?: number;
  // Conflict sympathy
  sympathy_score?: number;
  sympathy_expires_at?: Date | null;
  active_conflict_id?: string | null;
}

// ── Users ─────────────────────────────────────────────────

export interface User {
  id: string;
  email: string;
  password_hash: string;
  player_id: string | null;
  created_at: Date;
}

// ── Agents ────────────────────────────────────────────────

export interface Agent {
  id: string;
  agent_type: AgentTypeEnum;
  name: string;
  city: string | null;
  faction: string | null;
  personality_summary: string | null;
  character_summary: string | null;
  owned_spot_id: string | null;
  backstory: string | null;
  motivation: string | null;
  status: AgentStatus;
  heat: number;
  cash: number;
  loyalty_to_player: number;
  primary_player_id: string | null;
  faction_alignment: string | null;
  agent_state: string | null; // JSON
  drug_inventory: number;
  drug_inventory_type: string | null;
  org_id: string | null;
  venue_id: string | null;
  parent_agent_id: string | null;
  girlfriend_tier: number | null;
  availability_status: string | null;
  dating_agent_id: string | null;
  last_action_at: Date | null;
  created_at: Date;
}

// ── Organizations ─────────────────────────────────────────

export type OrgType = 'cartel' | 'mafia' | 'gang' | 'network' | 'syndicate';
export type HierarchyStyle = 'vertical' | 'cell' | 'franchise' | 'loose';
export type OrgStatus = 'active' | 'weakened' | 'dismantled';

export interface Organization {
  id: string;
  name: string;
  short_name: string;
  city: string;
  org_type: OrgType;
  drug_focus: string | null;   // JSON array
  hierarchy_style: HierarchyStyle;
  territory: string | null;    // JSON array
  rival_orgs: string | null;   // JSON array
  tribute_rate: number;
  heat_tolerance: number;
  status: OrgStatus;
  supply_level?: number;
  demand_level?: number;
  last_economic_tick?: Date | null;
  created_at: Date;
}

// ── Pill Stamps ──────────────────────────────────────────

export type StampQuality = 'standard' | 'high' | 'premium';
export type StampStatus = 'active' | 'discontinued';

export interface PillStamp {
  id: string;
  stamp_name: string;
  label: string;
  quality_tier: StampQuality;
  price_modifier: number;
  rep_bonus: number;
  rarity: number;
  lab_org_id: string | null;
  status: StampStatus;
  created_at: Date;
}

// ── Venue Staff Roles ────────────────────────────────────

export type VenueStaffRole =
  | 'venue_owner' | 'venue_manager' | 'promoter' | 'bartender'
  | 'house_mom' | 'dj' | 'bouncer' | 'dancer' | 'security' | 'budtender';

export type OrgRank =
  | 'boss' | 'underboss' | 'lieutenant' | 'captain' | 'enforcer' | 'soldier'
  | 'runner' | 'courier' | 'operator' | 'associate';

// ── Agent Memories ────────────────────────────────────────

export interface AgentMemory {
  id: string;
  agent_id: string;
  player_id: string | null;
  event_type: string;
  content: string;
  emotional_weight: 'positive' | 'negative' | 'neutral';
  importance: number;
  embedding: string | null;
  created_at: Date;
}

// ── Drug Connections ──────────────────────────────────────

export interface DrugConnection {
  id: string;
  player_id: string;
  drug_type: DrugType;
  city: string;
  tier: number;
  reliability_score: number;
  last_transaction: Date | null;
  total_volume: number;
  status: ConnectionStatus;
  agent_id: string | null;
  source_player_id: string | null;
  tribute_required: number;
  tribute_paid: number;
}

// ── Player Inventory ──────────────────────────────────────

export interface PlayerInventory {
  id: string;
  player_id: string;
  drug_type: DrugType;
  quantity: number;
  unit: string;
  buy_price_per_unit: number;
  connection_tier: number;
  acquired_at: Date;
  stash_location: string | null;
  is_produced: boolean;
  purity: number;
  producer_id: string | null;
  stamp_id: string | null;
}

// ── Property Cash ───────────────────────────────────────

export interface PropertyCash {
  id: string;
  player_id: string;
  property_asset_id: string;
  amount: number;
  updated_at: Date;
}

// ── Production Jobs ─────────────────────────────────────

export type ProductionJobStatus = 'in_progress' | 'completed' | 'raided' | 'failed';
export type ProducerType = 'player' | 'crew';

export interface ProductionJob {
  id: string;
  player_id: string;
  producer_id: string;
  producer_type: ProducerType;
  drug_type: 'ghb' | 'ketamine' | 'benzos' | 'steroids';
  quantity: number;
  ticks_remaining: number;
  ticks_total: number;
  purity_estimate: number;
  connection_id: string;
  total_cost: number;
  status: ProductionJobStatus;
  city: string;
  heat_generated: number;
  started_at: Date;
  completed_at: Date | null;
}

// ── Crew Members ──────────────────────────────────────────

export interface CrewMember {
  id: string;
  player_id: string;
  agent_id: string;
  role: CrewRole;
  hired_at: Date;
  weekly_wage: number;
  loyalty: number;
  skill_level: number;
  status: CrewStatus;
  current_delegation: string | null;
  heat_exposure: number;
  city: string | null;
  protected_agent_id: string | null;
}

// ── Faction Connections ───────────────────────────────────

export interface FactionConnection {
  id: string;
  player_id: string;
  city: string;
  standing: number;
  territory: number;
  status: FactionStatus;
  last_interaction: Date | null;
}

// ── Event Queue ───────────────────────────────────────────

export interface EventQueue {
  id: string;
  event_type: string;
  trigger_type: EventTrigger;
  scheduled_at: Date;
  priority: EventPriority;
  energy: number;
  payload: string | null;
  status: EventStatus;
  source_event_id: string | null;
  target_agent_id: string | null;
  target_player_id: string | null;
  intervention_window_until: Date | null;
  resolved_at: Date | null;
  outcome: string | null;
  created_at: Date;
}

// ── Prison Cases ──────────────────────────────────────────

export interface PrisonCase {
  id: string;
  player_id: string;
  arresting_agent_id: string | null;
  charges: string;
  drug_type: string | null;
  charge_severity: ChargeSeverity;
  stage: CaseStage;
  outcome: CaseOutcome | null;
  case_strength: number;
  base_sentence_days: number;
  final_sentence_days: number | null;
  sentence_start: Date | null;
  sentence_end: Date | null;
  bail_amount: number | null;
  bail_posted: boolean;
  lawyer_tier: number;
  plea_offered: boolean;
  plea_reduction_pct: number | null;
  cooperated: boolean;
  prior_convictions: number;
  trial_scheduled_at: Date | null;
  // Phase 4: Justice System Overhaul
  court_type: 'municipal' | 'federal';
  bail_type: 'ror' | 'cash' | 'denied' | null;
  arrest_visibility: 'quiet' | 'public';
  snitch_source_case_id: string | null;
  created_at: Date;
  resolved_at: Date | null;
}

// ── Spots ─────────────────────────────────────────────────

export interface Spot {
  id: string;
  city: string;
  name: string;
  spot_type: SpotTypeEnum;
  owner_type: SpotOwnerType;
  owner_id: string | null;
  venue_id: string | null;
  visibility: SpotVisibility;
  discovery_rep_min: number;
  demand_multiplier: number;
  price_multiplier: number;
  heat_multiplier: number;
  max_sell_per_visit: number;
  preferred_drugs: string | null;
  cop_presence: number;
  rival_presence: number;
  security_level: number;
  status: SpotStatus;
  expires_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

// ── Transaction Log ──────────────────────────────────────

export interface TransactionLog {
  id: string;
  player_id: string;
  connection_id: string | null;
  drug_type: DrugType;
  city: string;
  action: TransactionAction;
  quantity: number;
  price_per_unit: number;
  total_cost: number;
  heat_generated: number;
  tier_at_time: number;
  created_at: Date;
}

// ── Venues ────────────────────────────────────────────────

export interface Venue {
  id: string;
  player_id: string;
  venue_type: string;
  city: string;
  name: string;
  status: string;
  manager_id: string | null;
  harassment_level: number;
  is_world_venue: boolean;
  venue_subtype: string | null;
  org_id: string | null;
  open_hour: number | null;
  close_hour: number | null;
  heat_multiplier: number;
  price_multiplier: number;
  demand_multiplier: number;
  rep_gate: number;
  mob_tribute_rate: number;
  preferred_drugs: string | null;
  created_at: Date;
}

// ── Hits ──────────────────────────────────────────────────

export interface Hit {
  id: string;
  orderer_id: string;
  target_id: string;
  hitman_id: string | null;
  cost: number;
  success_prob: number;
  status: HitStatus;
  result_data: string | null;
  created_at: Date;
  resolved_at: Date | null;
}

// ── Phone Messages ────────────────────────────────────────

export interface PhoneMessage {
  id: string;
  from_id: string;
  to_id: string;
  from_type: 'player' | 'agent';
  to_type: 'player' | 'agent';
  content: string;
  is_read: boolean;
  created_at: Date;
}

// ── Shipping ──────────────────────────────────────────────

export interface Shipping {
  id: string;
  player_id: string;
  method: ShippingMethod;
  from_city: string;
  to_city: string;
  drug_type: DrugType;
  quantity: number;
  cost: number;
  status: ShippingStatus;
  departs_at: Date;
  arrives_at: Date;
  created_at: Date;
}

// ── Travel ────────────────────────────────────────────────

export interface Travel {
  id: string;
  player_id: string;
  from_city: string;
  to_city: string;
  method: TravelMethod;
  departs_at: Date;
  arrives_at: Date;
  status: TravelStatus;
  created_at: Date;
}

// ── Buyer Connections ─────────────────────────────────────

export interface BuyerConnection {
  id: string;
  player_id: string;
  buyer_agent_id: string;
  city: string;
  tier: number;
  total_sells: number;
  total_volume: number;
  reliability_score: number;
  status: ConnectionStatus;
  last_transaction: Date | null;
  drug_type?: string | null;
  demand_quantity?: number;
  price_premium?: number;
  org_id?: string | null;
  unlocked_at: Date;
  created_at: Date;
}

// ── Player Org Attention ──────────────────────────────────

export type DispositionLevel = 'unknown' | 'noticed' | 'tolerated' | 'respected' | 'trusted'
  | 'suspicious' | 'hostile' | 'war';
export type OffensiveStatus = 'none' | 'warned' | 'targeted' | 'war';

export interface PlayerOrgAttention {
  id: string;
  player_id: string;
  org_id: string;
  attention_level: number;
  last_approach_tick: number | null;
  last_approach_rank: string | null;
  tribute_status: 'none' | 'offered' | 'paying' | 'refused' | 'delinquent';
  tribute_rate: number | null;
  protection_active: boolean;
  territory_encroachment: boolean;
  total_tribute_paid: number;
  last_tribute_tick: number | null;
  disposition: DispositionLevel;
  disposition_score: number;
  encroachment_count: number;
  distribution_count: number;
  last_offense_at: Date | null;
  offensive_status: OffensiveStatus;
  created_at: Date;
  updated_at: Date;
}

// ── Player Org Trade Patterns ─────────────────────────────

export type TradeAction = 'buy' | 'sell_retail' | 'sell_wholesale';

export interface PlayerOrgTradePattern {
  id: string;
  player_id: string;
  org_id: string;
  city: string;
  drug_type: string;
  action: TradeAction;
  quantity: number;
  revenue: number;
  recorded_at: Date;
}

// ── Inference Log ─────────────────────────────────────────

export interface InferenceLog {
  id: string;
  agent_id: string | null;
  tier: string;
  model: string;
  system_prompt: string;
  user_prompt: string;
  response: string | null;
  tokens_in: number;
  tokens_out: number;
  latency_ms: number;
  error: string | null;
  created_at: Date;
}

// ── Supply Chain Links ───────────────────────────────────

export type SupplyChainStatus = 'active' | 'suspended' | 'burned';

export interface SupplyChainLink {
  id: string;
  supplier_id: string;
  buyer_id: string;
  drug_type: DrugType;
  city: string;
  tier: number;
  reliability: number;
  status: SupplyChainStatus;
  created_at: Date;
}

// ── Territory Control ────────────────────────────────────

export type TerritoryStatus = 'active' | 'contested' | 'lost';

export interface TerritoryControl {
  id: string;
  agent_id: string;
  spot_id: string;
  control_pct: number;
  status: TerritoryStatus;
  claimed_at: Date;
}

// ── City Market State ────────────────────────────────────

export interface CityMarketState {
  id: string;
  city: string;
  drug_type: DrugType;
  daily_demand: number;
  daily_supply: number;
  saturation: number;
  price_modifier: number;
  updated_at: Date;
}

// ── Player Assets ────────────────────────────────────────

export interface PlayerAsset {
  id: string;
  player_id: string;
  asset_category: AssetCategory;
  asset_name: string;
  asset_subtype: string;
  city: string | null;
  purchase_price: number;
  current_value: number;
  paid_with: PaidWith;
  condition_pct: number;
  is_visible: boolean;
  is_seizable: boolean;
  status: AssetOwnershipStatus;
  operational_role: string | null;
  seized_by_case_id: string | null;
  heat_generated: number;
  acquired_at: Date;
}

// ── Street Intel ─────────────────────────────────────────

export interface StreetIntel {
  id: string;
  player_id: string;
  entity_type: 'player' | 'agent';
  agent_id: string | null;
  recipient_role: string | null;
  intel_category: IntelCategory;
  intel_type: string;
  city: string;
  title: string;
  detail: string | null;
  data: string | null;
  source_ring: string;
  accuracy: number;
  modifier_value: number | null;
  expires_at: Date;
  is_read: boolean;
  is_acted_on: boolean;
  discovered_at: Date;
}

// ── Player City Heat ────────────────────────────────────

export interface PlayerCityHeat {
  id: string;
  player_id: string;
  city: string;
  heat: number;
  last_action: Date | null;
  updated_at: Date;
  arrested_in?: number;
}

// ── Player Memories ─────────────────────────────────────

export interface PlayerMemory {
  id: string;
  subject_id: string;
  target_id: string;
  event_type: PlayerMemoryEventType;
  content: string;
  trust_delta: number;
  importance: number;
  is_traumatic: boolean;
  city: string | null;
  created_at: Date;
}

// ── Player Skills ───────────────────────────────────────

export interface PlayerSkill {
  id: string;
  player_id: string;
  skill_name: string;
  level: number;
  xp: number;
  created_at: Date;
  updated_at: Date;
}

// ── Girlfriend Relationships ────────────────────────────

export type GirlfriendRelationshipType = 'girlfriend' | 'mentor' | 'associate';
export type GirlfriendRelationshipStatus = 'active' | 'ended' | 'hostile';

export interface GirlfriendRelationship {
  id: string;
  player_id: string;
  agent_id: string;
  relationship_type: GirlfriendRelationshipType;
  loyalty: number;
  started_at: Date;
  status: GirlfriendRelationshipStatus;
}

// ── Crew Events (Phase 4) ───────────────────────────────

export type CrewEventStatus = 'pending' | 'resolved' | 'expired';
export type CrewEventType = 'cousin_wants_in' | 'spotted_with_cops' | 'wants_promotion' |
  'personal_arrest' | 'side_hustle' | 'beef_with_other_crew' | 'family_emergency' | 'wants_out';

export interface CrewEvent {
  id: string;
  player_id: string;
  agent_id: string;
  event_type: CrewEventType;
  event_data: any;
  status: CrewEventStatus;
  created_at: Date;
  expires_at: Date;
  resolved_choice?: string | null;
}

// ── Girlfriend Events (Phase 4) ─────────────────────────

export type GirlfriendEventType = 'jealous_ex' | 'rival_targeting' | 'gf_arrested' |
  'stash_theft' | 'pregnancy_scare' | 'followed_home' |
  'father_discovers' | 'cartel_kidnap' | 'cartel_breakup_hit' |
  'dea_surveillance' | 'cartel_war' | 'father_demands' | 'org_war_target' |
  'dea_chemical_watch' | 'animal_rights_investigation' | 'medical_board_audit' |
  'bar_association_scrutiny';

export interface GirlfriendEvent {
  id: string;
  player_id: string;
  agent_id: string;
  event_type: GirlfriendEventType;
  event_data: any;
  status: CrewEventStatus;
  created_at: Date;
  expires_at: Date;
  resolved_choice?: string | null;
}

// ── Player Relationships ────────────────────────────────

export interface PlayerRelationship {
  id: string;
  player_a_id: string;
  player_b_id: string;
  trust_score: number;
  total_encounters: number;
  last_encounter_at: Date | null;
  status: PlayerRelationshipStatus;
  created_at: Date;
}

// ── Federal Task Forces ──────────────────────────────────

export type TaskForceStatus = 'active' | 'dissolved' | 'convicted';

export interface FederalTaskForce {
  id: string;
  target_player_id: string;
  agents: string | null;           // JSON array of agent IDs
  case_strength: number;
  financial_evidence: number;
  status: TaskForceStatus;
  created_at: Date;
  updated_at: Date;
}

// ── Player Conflicts ────────────────────────────────────

export type ConflictStatus = 'active' | 'cooling' | 'resolved';

export interface PlayerConflict {
  id: string;
  aggressor_id: string;
  defender_id: string;
  city: string;
  first_blood_action: string;
  aggressor_ring: string;
  defender_ring: string;
  ring_diff: number;
  aggressor_offensive_count: number;
  defender_offensive_count: number;
  status: ConflictStatus;
  sympathy_applied: boolean;
  started_at: Date;
  last_action_at: Date;
  resolved_at: Date | null;
}

// ── Cartel Tributes ──────────────────────────────────────

export type TributeStatus = 'active' | 'delinquent' | 'hostile';

export interface CartelTribute {
  id: string;
  player_id: string;
  cartel: string;
  tribute_pct: number;
  last_paid: Date | null;
  debt: number;
  status: TributeStatus;
  created_at: Date;
}

// ── Bounties ─────────────────────────────────────────────

export type BountySourceType = 'rival' | 'cartel' | 'cop' | 'player';
export type BountyStatus = 'active' | 'claimed' | 'expired';

export interface Bounty {
  id: string;
  target_player_id: string;
  source_type: BountySourceType;
  source_id: string | null;
  bounty_amount: number;
  status: BountyStatus;
  created_at: Date;
  expires_at: Date | null;
}

// ── Cartel Wars ──────────────────────────────────────────

export type CartelWarStatus = 'active' | 'ceasefire' | 'resolved';

export interface CartelWar {
  id: string;
  faction_a: string;
  faction_b: string;
  affected_cities: string | null;     // JSON array
  supply_disruption: string | null;   // JSON object
  price_modifier: string | null;      // JSON object
  started_at: Date;
  ends_at: Date;
  status: CartelWarStatus;
  winner: string | null;
}
