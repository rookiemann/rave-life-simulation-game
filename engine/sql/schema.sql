-- ============================================================
-- Rave Life — Unified SQLite Schema
-- Generated from MySQL schema.sql + all migrations (006–048)
-- + ai-brain-schema, companion-player-schema,
--   connection-system-schema, player-skills-schema
-- ============================================================

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- ── Players ───────────────────────────────────────────────
-- NOTE: users table excluded (auth not in this port)
CREATE TABLE IF NOT EXISTS players (
  id                        TEXT NOT NULL PRIMARY KEY,
  username                  TEXT NOT NULL UNIQUE,
  street_name               TEXT DEFAULT NULL,
  created_at                TEXT NOT NULL DEFAULT (datetime('now')),
  last_active               TEXT NOT NULL DEFAULT (datetime('now')),
  status                    TEXT NOT NULL DEFAULT 'active'
                            CHECK(status IN ('active','in_jail','in_prison','probation','dead')),
  player_mode               TEXT NOT NULL DEFAULT 'business'
                            CHECK(player_mode IN ('business','party')),
  mode_changed_at           TEXT DEFAULT NULL,
  city                      TEXT DEFAULT NULL,
  starting_city             TEXT DEFAULT NULL,
  drug_focus                TEXT DEFAULT NULL
                            CHECK(drug_focus IN ('ecstasy','cocaine','marijuana','ghb','ketamine','benzos','steroids','rohypnol')),
  companion_id              TEXT DEFAULT NULL,
  companion_player_id       TEXT DEFAULT NULL,
  current_spot_id           TEXT DEFAULT NULL,
  lifestyle_tier            TEXT NOT NULL DEFAULT 'crash_pad'
                            CHECK(lifestyle_tier IN ('homeless','crash_pad','studio','apartment','condo','penthouse')),
  phone_plan                TEXT NOT NULL DEFAULT 'contract',
  phone_bill_paid_at        TEXT DEFAULT NULL,
  snitch_count              INTEGER NOT NULL DEFAULT 0,
  lifestyle_paid_until      TEXT DEFAULT NULL,
  lifestyle_streak          INTEGER NOT NULL DEFAULT 0,
  cash_dirty                REAL NOT NULL DEFAULT 25000.00,
  cash_clean                REAL NOT NULL DEFAULT 0.00,
  commissary_balance        REAL NOT NULL DEFAULT 0.00,
  protection_level          INTEGER NOT NULL DEFAULT 0,
  heat                      REAL NOT NULL DEFAULT 0.00,
  addiction_level            REAL NOT NULL DEFAULT 0.00,
  ghb_leverage              REAL NOT NULL DEFAULT 0.00,
  street_reputation         REAL NOT NULL DEFAULT 0.00,
  social_reputation         REAL NOT NULL DEFAULT 0.00,
  prison_sentence_ends      TEXT DEFAULT NULL,
  prison_type               TEXT DEFAULT NULL
                            CHECK(prison_type IN ('jail','prison')),
  active_case_id            TEXT DEFAULT NULL,
  total_convictions         INTEGER NOT NULL DEFAULT 0,
  is_alive                  INTEGER NOT NULL DEFAULT 1,
  death_cause               TEXT DEFAULT NULL,
  death_at                  TEXT DEFAULT NULL,
  intro_complete            INTEGER NOT NULL DEFAULT 0,
  hunger                    REAL NOT NULL DEFAULT 0.00,
  last_ate_at               TEXT DEFAULT NULL,
  probation_ends            TEXT DEFAULT NULL,
  po_agent_id               TEXT DEFAULT NULL,
  last_action_at            TEXT DEFAULT NULL,
  -- 009: cost of living
  housing_source            TEXT NOT NULL DEFAULT 'rented'
                            CHECK(housing_source IN ('rented','owned','homeless','hotel')),
  rent_debt                 REAL NOT NULL DEFAULT 0.00,
  missed_rent_weeks         INTEGER NOT NULL DEFAULT 0,
  living_in_asset_id        TEXT DEFAULT NULL,
  -- 021: property stash
  home_is_stash             INTEGER NOT NULL DEFAULT 0,
  -- 022: location system
  current_location_type     TEXT NOT NULL DEFAULT 'street'
                            CHECK(current_location_type IN ('street','home','venue','spot','stash_house','traveling','offline')),
  current_location_id       TEXT DEFAULT NULL,
  -- 025: companion deployment
  companion_status          TEXT NOT NULL DEFAULT 'with_boss'
                            CHECK(companion_status IN ('with_boss','deployed','traveling')),
  companion_deployed_city   TEXT DEFAULT NULL,
  companion_mission         TEXT DEFAULT NULL
                            CHECK(companion_mission IN ('scout','sell','connect')),
  companion_deployed_at     TEXT DEFAULT NULL,
  -- 027: balance tuning
  rehab_count               INTEGER NOT NULL DEFAULT 0,
  rehab_last_at             TEXT DEFAULT NULL,
  rehab_addiction_before    INTEGER DEFAULT NULL,
  customs_scrutiny_pct      REAL NOT NULL DEFAULT 0.00,
  customs_last_shipment_at  TEXT DEFAULT NULL,
  customs_runs_30d          INTEGER NOT NULL DEFAULT 0,
  smuggle_carry_runs        INTEGER DEFAULT 0,
  smuggle_carry_last_at     TEXT DEFAULT NULL,
  companion_recovered       INTEGER NOT NULL DEFAULT 0,
  street_hustle_last        TEXT DEFAULT NULL,
  mode_transition_until     TEXT DEFAULT NULL,
  recovery_until            TEXT DEFAULT NULL,
  -- 029: player agency
  investigating_snitch_id   TEXT DEFAULT NULL,
  snitch_investigation_started_at TEXT DEFAULT NULL,
  tax_collection_last       TEXT DEFAULT NULL,
  lay_low_until             TEXT DEFAULT NULL,
  lay_low_messages_sent     INTEGER NOT NULL DEFAULT 0,
  -- 033: offensive tracking
  offensive_heat            REAL NOT NULL DEFAULT 0.00,
  last_offensive_action     TEXT DEFAULT NULL,
  offensive_action_count    INTEGER NOT NULL DEFAULT 0,
  -- 035: conflict consequences
  sympathy_score            REAL NOT NULL DEFAULT 0.00,
  sympathy_expires_at       TEXT DEFAULT NULL,
  active_conflict_id        TEXT DEFAULT NULL,
  -- 040: wage system
  wage_multiplier           REAL NOT NULL DEFAULT 1.00,
  -- 042: girlfriend cycling
  last_breakup_at           TEXT DEFAULT NULL,
  -- ai-brain-schema
  ai_state                  TEXT DEFAULT NULL,
  is_ai_dealer              INTEGER NOT NULL DEFAULT 0,
  lineage_id                TEXT DEFAULT NULL,
  -- companion-player-schema
  player_role               TEXT NOT NULL DEFAULT 'human'
                            CHECK(player_role IN ('human','ai_dealer','companion')),
  boss_player_id            TEXT DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS idx_players_status ON players (status);
CREATE INDEX IF NOT EXISTS idx_players_city ON players (city);
CREATE INDEX IF NOT EXISTS idx_players_mode ON players (player_mode);
CREATE INDEX IF NOT EXISTS idx_players_location ON players (city, current_location_type);
CREATE INDEX IF NOT EXISTS idx_players_po ON players (po_agent_id);
CREATE INDEX IF NOT EXISTS idx_boss_player ON players (boss_player_id);

-- ── Agents (AI Characters) ───────────────────────────────
CREATE TABLE IF NOT EXISTS agents (
  id                    TEXT NOT NULL PRIMARY KEY,
  agent_type            TEXT NOT NULL
                        CHECK(agent_type IN ('cop','snitch','girlfriend','lawyer','supplier','family',
                              'companion','crew_member','hitman','chemical_supplier','corrupt_vet',
                              'corrupt_doctor','crime_boss')),
  name                  TEXT NOT NULL,
  city                  TEXT DEFAULT NULL,
  faction               TEXT DEFAULT NULL,
  personality_summary   TEXT DEFAULT NULL,
  character_summary     TEXT DEFAULT NULL,
  owned_spot_id         TEXT DEFAULT NULL,
  backstory             TEXT DEFAULT NULL,
  motivation            TEXT DEFAULT NULL,
  status                TEXT NOT NULL DEFAULT 'active'
                        CHECK(status IN ('active','arrested','dead','flipped','inactive')),
  heat                  REAL NOT NULL DEFAULT 0.00,
  cash                  REAL NOT NULL DEFAULT 0.00,
  drug_inventory        INTEGER NOT NULL DEFAULT 0,
  drug_inventory_type   TEXT DEFAULT NULL,
  loyalty_to_player     REAL NOT NULL DEFAULT 50.00,
  primary_player_id     TEXT DEFAULT NULL,
  faction_alignment     TEXT DEFAULT NULL,
  agent_state           TEXT DEFAULT NULL,
  org_id                TEXT DEFAULT NULL,
  venue_id              TEXT DEFAULT NULL,
  parent_agent_id       TEXT DEFAULT NULL,
  girlfriend_tier       INTEGER DEFAULT NULL,
  availability_status   TEXT DEFAULT NULL
                        CHECK(availability_status IN ('available','dating_npc','dating_player','working','unavailable')),
  dating_agent_id       TEXT DEFAULT NULL,
  last_action_at        TEXT DEFAULT NULL,
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  -- 013: trait drift
  original_traits       TEXT DEFAULT NULL,
  -- 024: infrastructure flag
  is_infrastructure     INTEGER NOT NULL DEFAULT 0,
  -- 028: arrest tracking
  arrested_at           TEXT DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS idx_agents_type ON agents (agent_type);
CREATE INDEX IF NOT EXISTS idx_agents_city ON agents (city);
CREATE INDEX IF NOT EXISTS idx_agents_status ON agents (status);
CREATE INDEX IF NOT EXISTS idx_agents_player ON agents (primary_player_id);
CREATE INDEX IF NOT EXISTS idx_agent_org ON agents (org_id);
CREATE INDEX IF NOT EXISTS idx_agent_venue ON agents (venue_id);
CREATE INDEX IF NOT EXISTS idx_agents_venue_gf ON agents (venue_id, agent_type, availability_status);
CREATE INDEX IF NOT EXISTS idx_agents_gf_tier ON agents (agent_type, girlfriend_tier, city, availability_status);
CREATE INDEX IF NOT EXISTS idx_agents_type_city_status ON agents (agent_type, city, status);

-- ── Agent Memories ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS agent_memories (
  id               TEXT NOT NULL PRIMARY KEY,
  agent_id         TEXT NOT NULL,
  player_id        TEXT DEFAULT NULL,
  target_agent_id  TEXT DEFAULT NULL,
  event_type       TEXT NOT NULL,
  content          TEXT NOT NULL,
  emotional_weight TEXT NOT NULL DEFAULT 'neutral'
                   CHECK(emotional_weight IN ('positive','negative','neutral')),
  importance       INTEGER NOT NULL DEFAULT 5,
  is_traumatic     INTEGER NOT NULL DEFAULT 0,
  city             TEXT DEFAULT NULL,
  embedding        TEXT DEFAULT NULL,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_memories_agent ON agent_memories (agent_id);
CREATE INDEX IF NOT EXISTS idx_memories_player ON agent_memories (player_id);
CREATE INDEX IF NOT EXISTS idx_agent_memories_agent_type ON agent_memories (agent_id, event_type);
CREATE INDEX IF NOT EXISTS idx_agent_memories_target ON agent_memories (player_id);
CREATE INDEX IF NOT EXISTS idx_agent_memories_target_agent ON agent_memories (target_agent_id);

-- ── Drug Connections ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS drug_connections (
  id                TEXT NOT NULL PRIMARY KEY,
  player_id         TEXT NOT NULL,
  drug_type         TEXT NOT NULL
                    CHECK(drug_type IN ('ecstasy','cocaine','marijuana','ghb','ketamine','benzos','steroids','rohypnol')),
  city              TEXT NOT NULL,
  tier              INTEGER NOT NULL DEFAULT 1,
  reliability_score REAL NOT NULL DEFAULT 50.00,
  last_transaction  TEXT DEFAULT NULL,
  total_volume      INTEGER NOT NULL DEFAULT 0,
  status            TEXT NOT NULL DEFAULT 'active'
                    CHECK(status IN ('active','cold','burned','lost')),
  agent_id          TEXT DEFAULT NULL,
  source_player_id  TEXT DEFAULT NULL,
  tribute_required  INTEGER DEFAULT 0,
  tribute_paid      INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_conn_player ON drug_connections (player_id);
CREATE INDEX IF NOT EXISTS idx_conn_drug_city ON drug_connections (drug_type, city);
CREATE INDEX IF NOT EXISTS idx_conn_source_player ON drug_connections (source_player_id);

-- ── Player Inventory ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS player_inventory (
  id                 TEXT NOT NULL PRIMARY KEY,
  player_id          TEXT NOT NULL,
  drug_type          TEXT NOT NULL
                     CHECK(drug_type IN ('ecstasy','cocaine','marijuana','ghb','ketamine','benzos','steroids','rohypnol')),
  quantity           INTEGER NOT NULL DEFAULT 0,
  unit               TEXT NOT NULL,
  buy_price_per_unit REAL NOT NULL DEFAULT 0.00,
  connection_tier    INTEGER NOT NULL DEFAULT 1,
  acquired_at        TEXT NOT NULL DEFAULT (datetime('now')),
  stash_location     TEXT DEFAULT NULL,
  is_produced        INTEGER NOT NULL DEFAULT 0,
  purity             REAL NOT NULL DEFAULT 100.00,
  stamp_id           TEXT DEFAULT NULL,
  producer_id        TEXT DEFAULT NULL,
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_inv_player ON player_inventory (player_id);
CREATE INDEX IF NOT EXISTS idx_inv_stamp ON player_inventory (stamp_id);

-- ── Crew Members ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS crew_members (
  id                 TEXT NOT NULL PRIMARY KEY,
  player_id          TEXT NOT NULL,
  agent_id           TEXT NOT NULL,
  role               TEXT NOT NULL
                     CHECK(role IN ('muscle','runner','lookout','money_handler','fixer','manager','companion')),
  hired_at           TEXT NOT NULL DEFAULT (datetime('now')),
  weekly_wage        REAL NOT NULL DEFAULT 0.00,
  loyalty            REAL NOT NULL DEFAULT 50.00,
  skill_level        REAL NOT NULL DEFAULT 30.00,
  status             TEXT NOT NULL DEFAULT 'active'
                     CHECK(status IN ('active','arrested','dead','flipped','quit','disbanded','promoted')),
  current_delegation TEXT DEFAULT NULL,
  heat_exposure      REAL NOT NULL DEFAULT 0.00,
  city               TEXT DEFAULT NULL,
  protected_agent_id TEXT DEFAULT NULL,
  wage_satisfaction  INTEGER NOT NULL DEFAULT 50,
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_crew_player ON crew_members (player_id);
CREATE INDEX IF NOT EXISTS idx_crew_protected ON crew_members (protected_agent_id);

-- ── Faction Connections ───────────────────────────────────
CREATE TABLE IF NOT EXISTS faction_connections (
  id               TEXT NOT NULL PRIMARY KEY,
  player_id        TEXT NOT NULL,
  city             TEXT NOT NULL,
  standing         REAL NOT NULL DEFAULT 0.00,
  territory        REAL NOT NULL DEFAULT 0.00,
  status           TEXT NOT NULL DEFAULT 'neutral'
                   CHECK(status IN ('neutral','allied','hostile','ambassador')),
  last_interaction TEXT DEFAULT NULL,
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_faction_player ON faction_connections (player_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_faction_player_city ON faction_connections (player_id, city);

-- ── Event Queue ───────────────────────────────────────────
CREATE TABLE IF NOT EXISTS event_queue (
  id                        TEXT NOT NULL PRIMARY KEY,
  event_type                TEXT NOT NULL,
  trigger_type              TEXT NOT NULL DEFAULT 'reactive'
                            CHECK(trigger_type IN ('cron','scheduled','reactive')),
  scheduled_at              TEXT NOT NULL DEFAULT (datetime('now')),
  priority                  TEXT NOT NULL DEFAULT 'normal'
                            CHECK(priority IN ('urgent','high','normal','background')),
  energy                    REAL NOT NULL DEFAULT 1.00,
  payload                   TEXT DEFAULT NULL,
  status                    TEXT NOT NULL DEFAULT 'pending'
                            CHECK(status IN ('pending','processing','complete','failed')),
  source_event_id           TEXT DEFAULT NULL,
  target_agent_id           TEXT DEFAULT NULL,
  target_player_id          TEXT DEFAULT NULL,
  intervention_window_until TEXT DEFAULT NULL,
  resolved_at               TEXT DEFAULT NULL,
  outcome                   TEXT DEFAULT NULL,
  created_at                TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_events_status ON event_queue (status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_events_type ON event_queue (event_type);

-- ── Prison Cases ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS prison_cases (
  id                    TEXT NOT NULL PRIMARY KEY,
  player_id             TEXT NOT NULL,
  arresting_agent_id    TEXT DEFAULT NULL,
  charges               TEXT NOT NULL,
  drug_type             TEXT DEFAULT NULL,
  charge_severity       TEXT NOT NULL DEFAULT 'felony'
                        CHECK(charge_severity IN ('misdemeanor','felony','federal')),
  stage                 TEXT NOT NULL DEFAULT 'arraignment'
                        CHECK(stage IN ('arraignment','pre_trial','trial','resolved')),
  outcome               TEXT DEFAULT NULL
                        CHECK(outcome IN ('dismissed','probation','convicted','plea_deal')),
  case_strength         REAL NOT NULL DEFAULT 0.00,
  base_sentence_days    INTEGER NOT NULL DEFAULT 0,
  final_sentence_days   INTEGER DEFAULT NULL,
  sentence_start        TEXT DEFAULT NULL,
  sentence_end          TEXT DEFAULT NULL,
  bail_amount           REAL DEFAULT NULL,
  bail_posted           INTEGER NOT NULL DEFAULT 0,
  lawyer_tier           INTEGER NOT NULL DEFAULT 1,
  plea_offered          INTEGER NOT NULL DEFAULT 0,
  plea_reduction_pct    REAL DEFAULT NULL,
  cooperated            INTEGER NOT NULL DEFAULT 0,
  prior_convictions     INTEGER NOT NULL DEFAULT 0,
  trial_scheduled_at    TEXT DEFAULT NULL,
  court_type            TEXT NOT NULL DEFAULT 'municipal'
                        CHECK(court_type IN ('municipal','federal')),
  bail_type             TEXT DEFAULT 'cash'
                        CHECK(bail_type IN ('ror','cash','denied')),
  arrest_visibility     TEXT NOT NULL DEFAULT 'public'
                        CHECK(arrest_visibility IN ('quiet','public')),
  snitch_source_case_id TEXT DEFAULT NULL,
  lawyer_approached     INTEGER NOT NULL DEFAULT 0,
  lawyer_approached_at  TEXT DEFAULT NULL,
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at           TEXT DEFAULT NULL,
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_cases_player ON prison_cases (player_id);

-- ── Spots ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS spots (
  id                 TEXT NOT NULL PRIMARY KEY,
  city               TEXT NOT NULL,
  name               TEXT NOT NULL,
  spot_type          TEXT NOT NULL DEFAULT 'street_corner'
                     CHECK(spot_type IN (
                       'street_corner','park','club','rave','strip_club','house_party',
                       'after_party','bar','diner','motel','warehouse_rave',
                       'after_after_hours','barbershop','bodega','auto_shop','pool_hall',
                       'social_club','car_wash','pawn_shop','recording_studio','swap_meet',
                       'trap_house','party_store','coffee_shop','pharmacy','basketball_court',
                       'check_casher','western_union'
                     )),
  owner_type         TEXT NOT NULL DEFAULT 'world'
                     CHECK(owner_type IN ('world','player','rival')),
  owner_id           TEXT DEFAULT NULL,
  venue_id           TEXT DEFAULT NULL,
  visibility         TEXT NOT NULL DEFAULT 'public'
                     CHECK(visibility IN ('public','known','hidden','temporary')),
  discovery_rep_min  INTEGER NOT NULL DEFAULT 0,
  demand_multiplier  REAL NOT NULL DEFAULT 1.00,
  price_multiplier   REAL NOT NULL DEFAULT 1.00,
  heat_multiplier    REAL NOT NULL DEFAULT 1.00,
  max_sell_per_visit INTEGER NOT NULL DEFAULT 20,
  preferred_drugs    TEXT DEFAULT NULL,
  cop_presence       INTEGER NOT NULL DEFAULT 5,
  rival_presence     INTEGER NOT NULL DEFAULT 5,
  security_level     INTEGER NOT NULL DEFAULT 0,
  status             TEXT NOT NULL DEFAULT 'active'
                     CHECK(status IN ('active','closed','raided','temporary')),
  expires_at         TEXT DEFAULT NULL,
  created_at         TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at         TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_spots_city ON spots (city);
CREATE INDEX IF NOT EXISTS idx_spots_type ON spots (spot_type);

-- ── Transaction Log ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS transaction_log (
  id              TEXT NOT NULL PRIMARY KEY,
  player_id       TEXT NOT NULL,
  connection_id   TEXT DEFAULT NULL,
  drug_type       TEXT NOT NULL
                  CHECK(drug_type IN ('ecstasy','cocaine','marijuana','ghb','ketamine','benzos','steroids','rohypnol')),
  city            TEXT NOT NULL,
  action          TEXT NOT NULL CHECK(action IN ('buy','sell')),
  quantity        INTEGER NOT NULL,
  price_per_unit  REAL NOT NULL,
  total_cost      REAL NOT NULL,
  heat_generated  REAL NOT NULL DEFAULT 0.00,
  tier_at_time    INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_tx_player ON transaction_log (player_id);
CREATE INDEX IF NOT EXISTS idx_tx_drug ON transaction_log (drug_type);

-- ── Cash Flow Log (non-drug expenses/income) ─────────────
-- Tracks ALL non-drug cash movements: rent, food, crew wages,
-- travel, bail, robberies, lawyer fees, bribes, maintenance, etc.
CREATE TABLE IF NOT EXISTS cash_flow_log (
  id              TEXT NOT NULL PRIMARY KEY,
  player_id       TEXT NOT NULL,
  category        TEXT NOT NULL,  -- crew_salary, rent, food, travel, robbery, bail, lawyer, maintenance, launder, bribe, gift, asset_purchase, income, other
  amount          REAL NOT NULL,  -- negative = expense, positive = income
  description     TEXT DEFAULT NULL,
  city            TEXT DEFAULT NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_cashflow_player ON cash_flow_log (player_id);
CREATE INDEX IF NOT EXISTS idx_cashflow_category ON cash_flow_log (category);

-- ── Venues ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS venues (
  id                TEXT NOT NULL PRIMARY KEY,
  player_id         TEXT DEFAULT NULL,
  owner_agent_id    TEXT DEFAULT NULL,
  venue_type        TEXT NOT NULL DEFAULT '',
  city              TEXT NOT NULL,
  name              TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'building'
                    CHECK(status IN ('building','open','closed','seized')),
  is_world_venue    INTEGER DEFAULT 0,
  venue_subtype     TEXT DEFAULT NULL,
  org_id            TEXT DEFAULT NULL,
  open_hour         INTEGER DEFAULT NULL,
  close_hour        INTEGER DEFAULT NULL,
  heat_multiplier   REAL DEFAULT 1.00,
  price_multiplier  REAL DEFAULT 1.00,
  demand_multiplier REAL DEFAULT 1.00,
  rep_gate          INTEGER DEFAULT 0,
  mob_tribute_rate  REAL DEFAULT 0.00,
  preferred_drugs   TEXT DEFAULT NULL,
  manager_id        TEXT DEFAULT NULL,
  harassment_level  REAL NOT NULL DEFAULT 0.00,
  created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_venues_player ON venues (player_id);
CREATE INDEX IF NOT EXISTS idx_venues_agent ON venues (owner_agent_id);
CREATE INDEX IF NOT EXISTS idx_venue_world ON venues (is_world_venue);
CREATE INDEX IF NOT EXISTS idx_venue_org ON venues (org_id);
CREATE INDEX IF NOT EXISTS idx_venue_subtype ON venues (venue_subtype);

-- ── Hits ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS hits (
  id           TEXT NOT NULL PRIMARY KEY,
  orderer_id   TEXT NOT NULL,
  target_id    TEXT NOT NULL,
  hitman_id    TEXT DEFAULT NULL,
  cost         REAL NOT NULL,
  success_prob REAL NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK(status IN ('pending','in_progress','success','failed','aborted')),
  result_data  TEXT DEFAULT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at  TEXT DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS idx_hits_orderer ON hits (orderer_id);
CREATE INDEX IF NOT EXISTS idx_hits_target ON hits (target_id);

-- ── Phone Messages ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS phone_messages (
  id          TEXT NOT NULL PRIMARY KEY,
  from_id     TEXT NOT NULL,
  to_id       TEXT NOT NULL,
  from_type   TEXT NOT NULL CHECK(from_type IN ('player','agent')),
  to_type     TEXT NOT NULL CHECK(to_type IN ('player','agent')),
  content     TEXT NOT NULL,
  is_read     INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_msg_to ON phone_messages (to_id, is_read);
CREATE INDEX IF NOT EXISTS idx_msg_from ON phone_messages (from_id);

-- ── Shipping ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS shipping (
  id              TEXT NOT NULL PRIMARY KEY,
  player_id       TEXT NOT NULL,
  method          TEXT NOT NULL
                  CHECK(method IN ('usps','fedex','courier','freelance','standard_post','express_post','private_courier','freight')),
  from_city       TEXT NOT NULL,
  to_city         TEXT NOT NULL,
  drug_type       TEXT NOT NULL
                  CHECK(drug_type IN ('ecstasy','cocaine','marijuana','ghb','ketamine','benzos','steroids','rohypnol')),
  quantity        INTEGER NOT NULL,
  cost            REAL NOT NULL,
  status          TEXT NOT NULL DEFAULT 'in_transit'
                  CHECK(status IN ('in_transit','delivered','intercepted','lost')),
  departs_at      TEXT NOT NULL,
  arrives_at      TEXT NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_ship_player ON shipping (player_id);

-- ── Travel ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS travel (
  id          TEXT NOT NULL PRIMARY KEY,
  player_id   TEXT NOT NULL,
  from_city   TEXT NOT NULL,
  to_city     TEXT NOT NULL,
  method      TEXT NOT NULL
              CHECK(method IN ('drive','fly','amtrak','greyhound','border_crossing')),
  departs_at  TEXT NOT NULL,
  arrives_at  TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'in_transit'
              CHECK(status IN ('in_transit','arrived','cancelled')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_travel_player ON travel (player_id);

-- ── Buyer Connections ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS buyer_connections (
  id                TEXT NOT NULL PRIMARY KEY,
  player_id         TEXT NOT NULL,
  buyer_agent_id    TEXT NOT NULL,
  city              TEXT NOT NULL,
  tier              INTEGER NOT NULL DEFAULT 1,
  total_sells       INTEGER NOT NULL DEFAULT 0,
  total_volume      INTEGER NOT NULL DEFAULT 0,
  reliability_score REAL NOT NULL DEFAULT 50.00,
  status            TEXT NOT NULL DEFAULT 'active'
                    CHECK(status IN ('active','cold','burned','lost')),
  last_transaction  TEXT DEFAULT NULL,
  unlocked_at       TEXT NOT NULL DEFAULT (datetime('now')),
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  drug_type         TEXT DEFAULT NULL,
  demand_quantity   INTEGER NOT NULL DEFAULT 0,
  price_premium     REAL NOT NULL DEFAULT 1.00,
  org_id            TEXT DEFAULT NULL,
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_buyer_player ON buyer_connections (player_id);

-- ── Production Log ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS production_log (
  id             TEXT NOT NULL PRIMARY KEY,
  player_id      TEXT NOT NULL,
  drug_type      TEXT NOT NULL,
  quantity       INTEGER NOT NULL,
  cost           REAL NOT NULL,
  success        INTEGER NOT NULL DEFAULT 1,
  heat_generated REAL NOT NULL DEFAULT 0.00,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_prod_player ON production_log (player_id);

-- ── Spot Sales Log ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS spot_sales_log (
  id              TEXT NOT NULL PRIMARY KEY,
  player_id       TEXT NOT NULL,
  spot_id         TEXT NOT NULL,
  drug_type       TEXT NOT NULL
                  CHECK(drug_type IN ('ecstasy','cocaine','marijuana','ghb','ketamine','benzos','steroids','rohypnol')),
  quantity        INTEGER NOT NULL,
  price_per_unit  REAL NOT NULL,
  total_revenue   REAL NOT NULL,
  heat_generated  REAL NOT NULL DEFAULT 0.00,
  sale_type       TEXT NOT NULL DEFAULT 'retail'
                  CHECK(sale_type IN ('retail','bulk','meetup')),
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_spot_sales_player ON spot_sales_log (player_id);

-- ── Player Spot Discovery ─────────────────────────────────
CREATE TABLE IF NOT EXISTS player_spot_discovery (
  id            TEXT NOT NULL PRIMARY KEY,
  player_id     TEXT NOT NULL,
  spot_id       TEXT NOT NULL,
  discovered_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_discovery_unique ON player_spot_discovery (player_id, spot_id);

-- ── Crew Spot Assignments ─────────────────────────────────
CREATE TABLE IF NOT EXISTS crew_spot_assignments (
  id              TEXT NOT NULL PRIMARY KEY,
  crew_member_id  TEXT NOT NULL,
  spot_id         TEXT NOT NULL,
  assignment_type TEXT NOT NULL,
  assigned_at     TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (crew_member_id) REFERENCES crew_members(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_crew_spot ON crew_spot_assignments (spot_id);

-- ── Inference Log ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS inference_log (
  id            TEXT NOT NULL PRIMARY KEY,
  agent_id      TEXT DEFAULT NULL,
  tier          TEXT NOT NULL,
  model         TEXT NOT NULL,
  system_prompt TEXT NOT NULL,
  user_prompt   TEXT NOT NULL,
  response      TEXT DEFAULT NULL,
  tokens_in     INTEGER NOT NULL DEFAULT 0,
  tokens_out    INTEGER NOT NULL DEFAULT 0,
  latency_ms    INTEGER NOT NULL DEFAULT 0,
  error         TEXT DEFAULT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_inference_agent ON inference_log (agent_id);

-- ── Supply Chain Links (NPC-to-NPC) ─────────────────────
CREATE TABLE IF NOT EXISTS supply_chain_links (
  id           TEXT NOT NULL PRIMARY KEY,
  supplier_id  TEXT NOT NULL,
  buyer_id     TEXT NOT NULL,
  drug_type    TEXT NOT NULL
               CHECK(drug_type IN ('ecstasy','cocaine','marijuana','ghb','ketamine','benzos','steroids','rohypnol')),
  city         TEXT NOT NULL,
  tier         INTEGER NOT NULL DEFAULT 1,
  reliability  REAL NOT NULL DEFAULT 80.00,
  status       TEXT NOT NULL DEFAULT 'active'
               CHECK(status IN ('active','suspended','burned')),
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (supplier_id) REFERENCES agents(id) ON DELETE CASCADE,
  FOREIGN KEY (buyer_id) REFERENCES agents(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_scl_supplier ON supply_chain_links (supplier_id);
CREATE INDEX IF NOT EXISTS idx_scl_buyer ON supply_chain_links (buyer_id);
CREATE INDEX IF NOT EXISTS idx_scl_city ON supply_chain_links (city);

-- ── Territory Control ────────────────────────────────────
CREATE TABLE IF NOT EXISTS territory_control (
  id          TEXT NOT NULL PRIMARY KEY,
  agent_id    TEXT NOT NULL,
  spot_id     TEXT NOT NULL,
  control_pct REAL NOT NULL DEFAULT 100.00,
  status      TEXT NOT NULL DEFAULT 'active'
              CHECK(status IN ('active','contested','lost')),
  claimed_at  TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE,
  FOREIGN KEY (spot_id) REFERENCES spots(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_tc_agent ON territory_control (agent_id);
CREATE INDEX IF NOT EXISTS idx_tc_spot ON territory_control (spot_id);

-- ── City Market State ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS city_market_state (
  id             TEXT NOT NULL PRIMARY KEY,
  city           TEXT NOT NULL,
  drug_type      TEXT NOT NULL
                 CHECK(drug_type IN ('ecstasy','cocaine','marijuana','ghb','ketamine','benzos','steroids','rohypnol')),
  daily_demand   INTEGER NOT NULL DEFAULT 0,
  daily_supply   INTEGER NOT NULL DEFAULT 0,
  saturation     REAL NOT NULL DEFAULT 1.00,
  price_modifier REAL NOT NULL DEFAULT 1.00,
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cms_city_drug ON city_market_state (city, drug_type);

-- ── Player Assets ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS player_assets (
  id                TEXT NOT NULL PRIMARY KEY,
  player_id         TEXT NOT NULL,
  asset_category    TEXT NOT NULL
                    CHECK(asset_category IN ('communication','vehicle','real_estate','status_item',
                          'luxury','investment','equipment','document','venue')),
  asset_name        TEXT NOT NULL,
  asset_subtype     TEXT NOT NULL,
  city              TEXT DEFAULT NULL,
  purchase_price    REAL NOT NULL,
  current_value     REAL NOT NULL,
  paid_with         TEXT NOT NULL DEFAULT 'dirty'
                    CHECK(paid_with IN ('dirty','clean','mixed')),
  condition_pct     REAL NOT NULL DEFAULT 100.00,
  is_visible        INTEGER NOT NULL DEFAULT 1,
  is_seizable       INTEGER NOT NULL DEFAULT 1,
  status            TEXT NOT NULL DEFAULT 'owned'
                    CHECK(status IN ('owned','seized','destroyed','sold')),
  operational_role  TEXT DEFAULT NULL,
  seized_by_case_id TEXT DEFAULT NULL,
  heat_generated    REAL NOT NULL DEFAULT 0.00,
  acquired_at       TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_pa_player ON player_assets (player_id);
CREATE INDEX IF NOT EXISTS idx_pa_status ON player_assets (status);
CREATE INDEX IF NOT EXISTS idx_pa_city ON player_assets (city);
CREATE INDEX IF NOT EXISTS idx_pa_category ON player_assets (asset_category);

-- ── Street Intel (The Ear) ──────────────────────────────
CREATE TABLE IF NOT EXISTS street_intel (
  id              TEXT NOT NULL PRIMARY KEY,
  player_id       TEXT NOT NULL,
  entity_type     TEXT NOT NULL DEFAULT 'player'
                  CHECK(entity_type IN ('player','agent')),
  agent_id        TEXT DEFAULT NULL,
  recipient_role  TEXT DEFAULT NULL,
  intel_category  TEXT NOT NULL
                  CHECK(intel_category IN ('drug_market','asset_opportunity','people_movement',
                        'cop_activity','event_intel','property_listing')),
  intel_type      TEXT NOT NULL,
  city            TEXT NOT NULL,
  title           TEXT NOT NULL,
  detail          TEXT DEFAULT NULL,
  data            TEXT DEFAULT NULL,
  source_ring     TEXT NOT NULL DEFAULT 'street',
  accuracy        REAL NOT NULL DEFAULT 0.80,
  modifier_value  REAL DEFAULT NULL,
  expires_at      TEXT NOT NULL,
  is_read         INTEGER NOT NULL DEFAULT 0,
  is_acted_on     INTEGER NOT NULL DEFAULT 0,
  discovered_at   TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_si_player ON street_intel (player_id);
CREATE INDEX IF NOT EXISTS idx_si_category ON street_intel (intel_category);
CREATE INDEX IF NOT EXISTS idx_si_expires ON street_intel (expires_at);
CREATE INDEX IF NOT EXISTS idx_si_city ON street_intel (city);
CREATE INDEX IF NOT EXISTS idx_si_agent ON street_intel (agent_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_si_city_cat_exp ON street_intel (city, intel_category, expires_at);
CREATE INDEX IF NOT EXISTS idx_si_entity_type ON street_intel (entity_type, expires_at);

-- ── Player City Heat ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS player_city_heat (
  id                     TEXT NOT NULL PRIMARY KEY,
  player_id              TEXT NOT NULL,
  city                   TEXT NOT NULL,
  heat                   REAL NOT NULL DEFAULT 0.00,
  last_action            TEXT DEFAULT NULL,
  updated_at             TEXT NOT NULL DEFAULT (datetime('now')),
  consecutive_deal_ticks INTEGER NOT NULL DEFAULT 0,
  last_deal_at           TEXT DEFAULT NULL,
  arrested_in            INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pch_player_city ON player_city_heat (player_id, city);
CREATE INDEX IF NOT EXISTS idx_pch_player ON player_city_heat (player_id);
CREATE INDEX IF NOT EXISTS idx_city_heat_deal_ticks ON player_city_heat (consecutive_deal_ticks);

-- ── Player Girlfriends (006) ─────────────────────────────
CREATE TABLE IF NOT EXISTS player_girlfriends (
  id                TEXT NOT NULL PRIMARY KEY,
  player_id         TEXT NOT NULL,
  agent_id          TEXT NOT NULL,
  relationship_type TEXT NOT NULL DEFAULT 'girlfriend'
                    CHECK(relationship_type IN ('girlfriend','mentor','associate')),
  loyalty           REAL NOT NULL DEFAULT 50.00,
  started_at        TEXT NOT NULL DEFAULT (datetime('now')),
  status            TEXT NOT NULL DEFAULT 'active'
                    CHECK(status IN ('active','ended','hostile')),
  ended_at          TEXT DEFAULT NULL,
  grudge_expires_at TEXT DEFAULT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_player_agent ON player_girlfriends (player_id, agent_id);
CREATE INDEX IF NOT EXISTS idx_player_status ON player_girlfriends (player_id, status);
CREATE INDEX IF NOT EXISTS idx_gf_agent ON player_girlfriends (agent_id);
CREATE INDEX IF NOT EXISTS idx_gf_grudge ON player_girlfriends (player_id, status, grudge_expires_at);

-- ── Production Jobs (007) ─────────────────────────────────
CREATE TABLE IF NOT EXISTS production_jobs (
  id              TEXT NOT NULL PRIMARY KEY,
  player_id       TEXT NOT NULL,
  producer_id     TEXT NOT NULL,
  producer_type   TEXT NOT NULL DEFAULT 'player'
                  CHECK(producer_type IN ('player','crew')),
  drug_type       TEXT NOT NULL
                  CHECK(drug_type IN ('ghb','ketamine','benzos','steroids')),
  quantity        INTEGER NOT NULL,
  ticks_remaining INTEGER NOT NULL,
  ticks_total     INTEGER NOT NULL,
  purity_estimate REAL NOT NULL DEFAULT 50.00,
  connection_id   TEXT NOT NULL,
  total_cost      REAL NOT NULL DEFAULT 0.00,
  status          TEXT NOT NULL DEFAULT 'in_progress'
                  CHECK(status IN ('in_progress','completed','raided','failed')),
  city            TEXT NOT NULL,
  heat_generated  REAL NOT NULL DEFAULT 0.0000,
  started_at      TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at    TEXT DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS idx_prod_jobs_player ON production_jobs (player_id);
CREATE INDEX IF NOT EXISTS idx_prod_jobs_status ON production_jobs (status);
CREATE INDEX IF NOT EXISTS idx_prod_jobs_producer ON production_jobs (producer_id);

-- ── Prison Facilities (008) ──────────────────────────────
CREATE TABLE IF NOT EXISTS prison_facilities (
  id                      TEXT NOT NULL PRIMARY KEY,
  city                    TEXT NOT NULL,
  name                    TEXT NOT NULL,
  facility_type           TEXT NOT NULL
                          CHECK(facility_type IN ('county_jail','federal_detention','state_prison','federal_pen',
                                'dutch_prison','colombian_prison','mexican_prison')),
  capacity                INTEGER NOT NULL DEFAULT 200,
  corruption_level        REAL NOT NULL DEFAULT 0.30,
  violence_level          REAL NOT NULL DEFAULT 0.40,
  contraband_flow         REAL NOT NULL DEFAULT 0.30,
  visiting_frequency_days INTEGER NOT NULL DEFAULT 7,
  drug_testing            INTEGER NOT NULL DEFAULT 0,
  created_at              TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pf_city ON prison_facilities (city);
CREATE INDEX IF NOT EXISTS idx_pf_type ON prison_facilities (facility_type);

-- ── Prison Inmates (008) ──────────────────────────────────
CREATE TABLE IF NOT EXISTS prison_inmates (
  id                 TEXT NOT NULL PRIMARY KEY,
  player_id          TEXT NOT NULL,
  facility_id        TEXT NOT NULL,
  case_id            TEXT,
  admitted_at        TEXT NOT NULL,
  release_at         TEXT DEFAULT NULL,
  status             TEXT NOT NULL DEFAULT 'active'
                     CHECK(status IN ('active','released','transferred','dead')),
  phone_tier         TEXT NOT NULL DEFAULT 'payphone'
                     CHECK(phone_tier IN ('payphone','commissary','smuggled')),
  sms_remaining      INTEGER NOT NULL DEFAULT 3,
  sms_max            INTEGER NOT NULL DEFAULT 3,
  commissary_balance INTEGER NOT NULL DEFAULT 0,
  protection_level   INTEGER NOT NULL DEFAULT 0,
  cell_block         TEXT DEFAULT 'A',
  current_location   TEXT NOT NULL DEFAULT 'cell_block'
                     CHECK(current_location IN ('cell_block','yard','commissary','visiting_room',
                           'library','workshop','chapel','court_bus','infirmary')),
  incident_count     INTEGER NOT NULL DEFAULT 0,
  good_behavior_days INTEGER NOT NULL DEFAULT 0,
  good_time_earned   REAL NOT NULL DEFAULT 0,
  total_days_served  INTEGER NOT NULL DEFAULT 0,
  is_shot_caller     INTEGER NOT NULL DEFAULT 0,
  created_at         TEXT DEFAULT (datetime('now')),
  updated_at         TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pi_player ON prison_inmates (player_id);
CREATE INDEX IF NOT EXISTS idx_pi_facility ON prison_inmates (facility_id);
CREATE INDEX IF NOT EXISTS idx_pi_status ON prison_inmates (status);

-- ── Prison Agents (008) ──────────────────────────────────
CREATE TABLE IF NOT EXISTS prison_agents (
  id              TEXT NOT NULL PRIMARY KEY,
  facility_id     TEXT NOT NULL,
  name            TEXT NOT NULL,
  role            TEXT NOT NULL
                  CHECK(role IN ('inmate','guard','shot_caller','jailhouse_lawyer',
                        'smuggler','cook','enforcer','connected_inmate')),
  personality     TEXT,
  backstory       TEXT,
  connection_city TEXT,
  connection_drug TEXT,
  connection_tier INTEGER DEFAULT 0,
  crew_potential  INTEGER NOT NULL DEFAULT 0,
  crew_role       TEXT DEFAULT NULL
                  CHECK(crew_role IN ('muscle','runner','lookout','money_handler','fixer')),
  skill_teaches   TEXT DEFAULT NULL,
  is_corrupt      INTEGER NOT NULL DEFAULT 0,
  bribe_cost      INTEGER DEFAULT 0,
  shakedown_rate  REAL DEFAULT 0.00,
  release_day     INTEGER DEFAULT NULL,
  status          TEXT NOT NULL DEFAULT 'active'
                  CHECK(status IN ('active','released','transferred','dead')),
  created_at      TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pa_facility ON prison_agents (facility_id);
CREATE INDEX IF NOT EXISTS idx_pa_role ON prison_agents (role);

-- ── Prison Relationships (008) ────────────────────────────
CREATE TABLE IF NOT EXISTS prison_relationships (
  id                 TEXT NOT NULL PRIMARY KEY,
  inmate_id          TEXT NOT NULL,
  agent_id           TEXT NOT NULL,
  stage              TEXT NOT NULL DEFAULT 'awareness'
                     CHECK(stage IN ('awareness','testing','building','bonding','locked_in','brothers')),
  trust              INTEGER NOT NULL DEFAULT 0,
  total_interactions INTEGER NOT NULL DEFAULT 0,
  favors_given       INTEGER NOT NULL DEFAULT 0,
  favors_received    INTEGER NOT NULL DEFAULT 0,
  last_interaction   TEXT DEFAULT NULL,
  intro_unlocked     INTEGER NOT NULL DEFAULT 0,
  skill_unlocked     INTEGER NOT NULL DEFAULT 0,
  crew_offered       INTEGER NOT NULL DEFAULT 0,
  created_at         TEXT DEFAULT (datetime('now')),
  updated_at         TEXT DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uk_pr_pair ON prison_relationships (inmate_id, agent_id);
CREATE INDEX IF NOT EXISTS idx_pr_inmate ON prison_relationships (inmate_id);
CREATE INDEX IF NOT EXISTS idx_pr_stage ON prison_relationships (stage);

-- ── Prison Skills (008) ──────────────────────────────────
CREATE TABLE IF NOT EXISTS prison_skills (
  id              TEXT NOT NULL PRIMARY KEY,
  player_id       TEXT NOT NULL,
  skill_name      TEXT NOT NULL
                  CHECK(skill_name IN ('fighting','chemistry','legal_knowledge','networking',
                        'languages','hustle','patience','cooking','intimidation')),
  level           INTEGER NOT NULL DEFAULT 0,
  xp              INTEGER NOT NULL DEFAULT 0,
  xp_next_level   INTEGER NOT NULL DEFAULT 100,
  source_facility TEXT,
  created_at      TEXT DEFAULT (datetime('now')),
  updated_at      TEXT DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uk_ps_player_skill ON prison_skills (player_id, skill_name);
CREATE INDEX IF NOT EXISTS idx_ps_player ON prison_skills (player_id);

-- ── Prison Economy (008) ──────────────────────────────────
CREATE TABLE IF NOT EXISTS prison_economy (
  id               TEXT NOT NULL PRIMARY KEY,
  inmate_id        TEXT NOT NULL,
  transaction_type TEXT NOT NULL
                   CHECK(transaction_type IN ('buy_commissary','sell_contraband','buy_contraband',
                         'bribe_guard','protection_payment','favor_exchange',
                         'gambling','trade','phone_purchase')),
  counterparty_id  TEXT,
  amount           INTEGER NOT NULL,
  item             TEXT,
  created_at       TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pe_inmate ON prison_economy (inmate_id);
CREATE INDEX IF NOT EXISTS idx_pe_type ON prison_economy (transaction_type);

-- ── Prison Events (008) ──────────────────────────────────
CREATE TABLE IF NOT EXISTS prison_events (
  id                     TEXT NOT NULL PRIMARY KEY,
  inmate_id              TEXT NOT NULL,
  facility_id            TEXT NOT NULL,
  event_type             TEXT NOT NULL
                         CHECK(event_type IN ('shakedown','fight','stabbing','riot','lockdown',
                               'contraband_found','phone_confiscated','guard_change',
                               'new_inmate_arrival','inmate_release','court_bus_encounter',
                               'visitor','infirmary','drug_test','transfer',
                               'shot_caller_challenge','protection_failure',
                               'good_behavior_bonus','sentence_reduction')),
  severity               TEXT NOT NULL DEFAULT 'minor'
                         CHECK(severity IN ('minor','moderate','major','critical')),
  description            TEXT,
  outcome                TEXT,
  affected_relationships TEXT,
  xp_gained              TEXT,
  commissary_delta       INTEGER DEFAULT 0,
  created_at             TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pev_inmate ON prison_events (inmate_id);
CREATE INDEX IF NOT EXISTS idx_pev_facility ON prison_events (facility_id);
CREATE INDEX IF NOT EXISTS idx_pev_type ON prison_events (event_type);

-- ── Prison Daily Choices (008) ────────────────────────────
CREATE TABLE IF NOT EXISTS prison_daily_choices (
  id               TEXT NOT NULL PRIMARY KEY,
  inmate_id        TEXT NOT NULL,
  game_day         INTEGER NOT NULL,
  time_block       TEXT NOT NULL
                   CHECK(time_block IN ('early_morning','morning','midday','afternoon',
                         'evening','night','lights_out')),
  location_chosen  TEXT NOT NULL
                   CHECK(location_chosen IN ('cell_block','yard','commissary','visiting_room',
                         'library','workshop','chapel','infirmary')),
  activity         TEXT,
  agent_interacted TEXT,
  xp_gained        TEXT,
  event_triggered  TEXT,
  created_at       TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pdc_inmate_day ON prison_daily_choices (inmate_id, game_day);

-- ── Prison Visitors (008) ─────────────────────────────────
CREATE TABLE IF NOT EXISTS prison_visitors (
  id               TEXT NOT NULL PRIMARY KEY,
  inmate_id        TEXT NOT NULL,
  visitor_type     TEXT NOT NULL
                   CHECK(visitor_type IN ('lawyer','girlfriend','crew','family','connection','unknown')),
  visitor_agent_id TEXT,
  visitor_name     TEXT,
  scheduled_day    INTEGER NOT NULL,
  completed        INTEGER NOT NULL DEFAULT 0,
  smuggle_attempt  INTEGER NOT NULL DEFAULT 0,
  smuggle_success  INTEGER DEFAULT NULL,
  smuggle_item     TEXT DEFAULT NULL,
  outcome          TEXT,
  created_at       TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pv_inmate ON prison_visitors (inmate_id);
CREATE INDEX IF NOT EXISTS idx_pv_day ON prison_visitors (scheduled_day);

-- ── Rent Debts (009) ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS rent_debts (
  id          TEXT NOT NULL PRIMARY KEY,
  player_id   TEXT NOT NULL,
  city        TEXT NOT NULL,
  amount      REAL NOT NULL DEFAULT 0.00,
  status      TEXT NOT NULL DEFAULT 'active'
              CHECK(status IN ('active','paid','written_off')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS idx_rent_debts_player ON rent_debts (player_id);
CREATE INDEX IF NOT EXISTS idx_rent_debts_city ON rent_debts (player_id, city);

-- ── Player Debts (009) ────────────────────────────────────
CREATE TABLE IF NOT EXISTS player_debts (
  id               TEXT NOT NULL PRIMARY KEY,
  debtor_id        TEXT NOT NULL,
  creditor_id      TEXT NOT NULL,
  original_amount  INTEGER NOT NULL,
  remaining_amount INTEGER NOT NULL,
  debt_type        TEXT NOT NULL DEFAULT 'cash'
                   CHECK(debt_type IN ('bail','cash','drugs','favor')),
  reason           TEXT DEFAULT NULL,
  created_tick     INTEGER NOT NULL DEFAULT 0,
  last_payment_tick INTEGER DEFAULT NULL,
  status           TEXT NOT NULL DEFAULT 'active'
                   CHECK(status IN ('active','paid','defaulted','forgiven')),
  created_at       TEXT DEFAULT (datetime('now')),
  updated_at       TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (debtor_id) REFERENCES players(id) ON DELETE CASCADE,
  FOREIGN KEY (creditor_id) REFERENCES players(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_debtor ON player_debts (debtor_id, status);
CREATE INDEX IF NOT EXISTS idx_creditor ON player_debts (creditor_id, status);

-- ── Organizations (010) ──────────────────────────────────
CREATE TABLE IF NOT EXISTS organizations (
  id               TEXT NOT NULL PRIMARY KEY,
  name             TEXT NOT NULL,
  short_name       TEXT NOT NULL,
  city             TEXT NOT NULL,
  org_type         TEXT NOT NULL
                   CHECK(org_type IN ('cartel','mafia','gang','network','syndicate')),
  drug_focus       TEXT,
  hierarchy_style  TEXT NOT NULL DEFAULT 'vertical'
                   CHECK(hierarchy_style IN ('vertical','cell','franchise','loose')),
  territory        TEXT,
  rival_orgs       TEXT,
  tribute_rate     REAL DEFAULT 0.00,
  heat_tolerance   INTEGER DEFAULT 50,
  status           TEXT NOT NULL DEFAULT 'active'
                   CHECK(status IN ('active','weakened','dismantled')),
  created_at       TEXT DEFAULT (datetime('now')),
  power_score      INTEGER NOT NULL DEFAULT 100,
  territory_pct    REAL NOT NULL DEFAULT 0,
  supply_level     REAL NOT NULL DEFAULT 100.00,
  demand_level     REAL NOT NULL DEFAULT 50.00,
  last_economic_tick TEXT DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS idx_org_city ON organizations (city);
CREATE INDEX IF NOT EXISTS idx_org_type ON organizations (org_type);
CREATE INDEX IF NOT EXISTS idx_org_status ON organizations (status);

-- ── Pill Stamps (010) ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS pill_stamps (
  id             TEXT NOT NULL PRIMARY KEY,
  stamp_name     TEXT NOT NULL,
  label          TEXT NOT NULL,
  quality_tier   TEXT NOT NULL DEFAULT 'standard'
                 CHECK(quality_tier IN ('standard','high','premium')),
  price_modifier REAL NOT NULL DEFAULT 1.00,
  rep_bonus      REAL NOT NULL DEFAULT 0.00,
  rarity         REAL NOT NULL DEFAULT 1.00,
  lab_org_id     TEXT,
  status         TEXT NOT NULL DEFAULT 'active'
                 CHECK(status IN ('active','discontinued')),
  created_at     TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (lab_org_id) REFERENCES organizations(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_stamp_quality ON pill_stamps (quality_tier);
CREATE INDEX IF NOT EXISTS idx_stamp_lab ON pill_stamps (lab_org_id);

-- ── Subordinate Orders (011) ──────────────────────────────
CREATE TABLE IF NOT EXISTS subordinate_orders (
  id               TEXT NOT NULL PRIMARY KEY,
  issuer_type      TEXT NOT NULL CHECK(issuer_type IN ('player','agent')),
  issuer_id        TEXT NOT NULL,
  subordinate_id   TEXT NOT NULL,
  subordinate_type TEXT NOT NULL
                   CHECK(subordinate_type IN ('crew','companion','lieutenant','junior_cop','runner','venue_manager')),
  order_type       TEXT NOT NULL,
  response         TEXT NOT NULL
                   CHECK(response IN ('comply','negotiate','refuse','comply_reluctantly','ghost')),
  work_quality     REAL DEFAULT 1.00,
  reason           TEXT,
  city             TEXT,
  created_at       TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_issuer ON subordinate_orders (issuer_type, issuer_id);
CREATE INDEX IF NOT EXISTS idx_subordinate ON subordinate_orders (subordinate_id);
CREATE INDEX IF NOT EXISTS idx_sub_orders_created ON subordinate_orders (created_at);

-- ── Connection Offers (012) ───────────────────────────────
CREATE TABLE IF NOT EXISTS connection_offers (
  id                     TEXT NOT NULL PRIMARY KEY,
  offerer_id             TEXT NOT NULL,
  target_id              TEXT NOT NULL,
  agent_id               TEXT DEFAULT NULL,
  intro_source_agent_id  TEXT DEFAULT NULL,
  drug_type              TEXT NOT NULL
                         CHECK(drug_type IN ('ecstasy','cocaine','marijuana','ghb','ketamine','benzos','steroids','rohypnol')),
  price_per_unit         REAL NOT NULL,
  message                TEXT DEFAULT NULL,
  status                 TEXT NOT NULL DEFAULT 'pending'
                         CHECK(status IN ('pending','accepted','rejected','expired')),
  created_at             TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at             TEXT NOT NULL,
  updated_at             TEXT DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS idx_offer_target ON connection_offers (target_id);
CREATE INDEX IF NOT EXISTS idx_offer_offerer ON connection_offers (offerer_id);
CREATE INDEX IF NOT EXISTS idx_offer_agent ON connection_offers (agent_id);

-- ── City Events (014) ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS city_events (
  id                    TEXT NOT NULL PRIMARY KEY,
  city                  TEXT NOT NULL,
  event_type            TEXT NOT NULL,
  title                 TEXT NOT NULL,
  description           TEXT,
  severity              TEXT DEFAULT 'moderate'
                        CHECK(severity IN ('minor','moderate','major','crisis')),
  affected_drugs        TEXT DEFAULT NULL,
  buy_price_modifier    REAL DEFAULT 1.00,
  sell_price_modifier   REAL DEFAULT 1.00,
  demand_modifier       REAL DEFAULT 1.00,
  heat_modifier         REAL DEFAULT 1.00,
  cop_activity_modifier REAL DEFAULT 1.00,
  starts_at             TEXT NOT NULL DEFAULT (datetime('now')),
  ends_at               TEXT NOT NULL,
  duration_hours        INTEGER NOT NULL DEFAULT 6,
  is_public             INTEGER DEFAULT 0,
  discovery_chance      REAL DEFAULT 0.30,
  llm_generated         INTEGER DEFAULT 0,
  created_at            TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_city_active ON city_events (city, ends_at);
CREATE INDEX IF NOT EXISTS idx_active_events ON city_events (ends_at);

-- ── Source Production (016) ───────────────────────────────
CREATE TABLE IF NOT EXISTS source_production (
  id             TEXT NOT NULL PRIMARY KEY,
  source_city    TEXT NOT NULL,
  drug_type      TEXT NOT NULL,
  daily_quota    INTEGER NOT NULL DEFAULT 0,
  produced_today INTEGER NOT NULL DEFAULT 0,
  last_reset_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_source_city_drug ON source_production (source_city, drug_type);

-- ── Girlfriend Respawn Queue (017) ────────────────────────
CREATE TABLE IF NOT EXISTS girlfriend_respawn_queue (
  id           TEXT NOT NULL PRIMARY KEY,
  venue_id     TEXT DEFAULT NULL,
  city         TEXT NOT NULL,
  archetype    TEXT NOT NULL,
  tier         INTEGER NOT NULL,
  scheduled_at TEXT NOT NULL,
  spawned      INTEGER DEFAULT 0,
  created_at   TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_respawn_pending ON girlfriend_respawn_queue (spawned, scheduled_at);

-- ── Girlfriend Fondness (017) ─────────────────────────────
CREATE TABLE IF NOT EXISTS girlfriend_fondness (
  id                  TEXT NOT NULL PRIMARY KEY,
  girlfriend_id       TEXT NOT NULL,
  player_id           TEXT NOT NULL,
  fondness            REAL NOT NULL DEFAULT 0,
  interaction_count   INTEGER NOT NULL DEFAULT 0,
  last_interaction_at TEXT DEFAULT NULL,
  created_at          TEXT DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_gf_fondness_pair ON girlfriend_fondness (girlfriend_id, player_id);
CREATE INDEX IF NOT EXISTS idx_gf_fondness_player ON girlfriend_fondness (player_id, fondness);

-- ── Stashed Inventory (020) ──────────────────────────────
CREATE TABLE IF NOT EXISTS stashed_inventory (
  id                TEXT NOT NULL PRIMARY KEY,
  player_id         TEXT NOT NULL,
  property_asset_id TEXT NOT NULL,
  drug_type         TEXT NOT NULL,
  quantity          INTEGER NOT NULL DEFAULT 0,
  stashed_at        TEXT DEFAULT (datetime('now')),
  location_type     TEXT NOT NULL DEFAULT 'owned_property'
                    CHECK(location_type IN ('owned_property','rented_residence')),
  city              TEXT DEFAULT NULL,
  FOREIGN KEY (player_id) REFERENCES players(id)
);
CREATE INDEX IF NOT EXISTS idx_stash_player ON stashed_inventory (player_id);
CREATE INDEX IF NOT EXISTS idx_stash_property ON stashed_inventory (property_asset_id);

-- ── Player-Org Attention (024) ────────────────────────────
CREATE TABLE IF NOT EXISTS player_org_attention (
  id                      TEXT NOT NULL PRIMARY KEY,
  player_id               TEXT NOT NULL,
  org_id                  TEXT NOT NULL,
  attention_level         REAL NOT NULL DEFAULT 0,
  last_approach_tick      INTEGER DEFAULT NULL,
  last_approach_rank      TEXT DEFAULT NULL,
  tribute_status          TEXT NOT NULL DEFAULT 'none'
                          CHECK(tribute_status IN ('none','offered','paying','refused','delinquent')),
  tribute_rate            REAL DEFAULT NULL,
  protection_active       INTEGER NOT NULL DEFAULT 0,
  territory_encroachment  INTEGER NOT NULL DEFAULT 0,
  total_tribute_paid      REAL NOT NULL DEFAULT 0,
  last_tribute_tick       INTEGER DEFAULT NULL,
  created_at              TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at              TEXT NOT NULL DEFAULT (datetime('now')),
  -- 034: syndicate enhancement
  disposition             TEXT NOT NULL DEFAULT 'unknown'
                          CHECK(disposition IN ('unknown','noticed','tolerated','respected','trusted',
                                'suspicious','hostile','war')),
  disposition_score       REAL NOT NULL DEFAULT 0,
  encroachment_count      INTEGER NOT NULL DEFAULT 0,
  distribution_count      INTEGER NOT NULL DEFAULT 0,
  last_offense_at         TEXT DEFAULT NULL,
  offensive_status        TEXT NOT NULL DEFAULT 'none'
                          CHECK(offensive_status IN ('none','warned','targeted','war')),
  FOREIGN KEY (player_id) REFERENCES players(id),
  FOREIGN KEY (org_id) REFERENCES organizations(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uk_player_org ON player_org_attention (player_id, org_id);
CREATE INDEX IF NOT EXISTS idx_org_attention ON player_org_attention (org_id, attention_level);
CREATE INDEX IF NOT EXISTS idx_player_attention ON player_org_attention (player_id, attention_level);

-- ── Hotel Stays (025) ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS hotel_stays (
  id              TEXT NOT NULL PRIMARY KEY,
  player_id       TEXT NOT NULL,
  city            TEXT NOT NULL,
  spot_id         TEXT DEFAULT NULL,
  daily_rate      REAL NOT NULL,
  balance_prepaid REAL NOT NULL DEFAULT 0,
  checked_in_at   TEXT NOT NULL DEFAULT (datetime('now')),
  checked_out_at  TEXT DEFAULT NULL,
  status          TEXT NOT NULL DEFAULT 'active'
                  CHECK(status IN ('active','evicted','checked_out')),
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_hotel_player ON hotel_stays (player_id);
CREATE INDEX IF NOT EXISTS idx_hotel_active ON hotel_stays (player_id, city, status);

-- ── Crew Events (028) ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS crew_events (
  id              TEXT NOT NULL PRIMARY KEY,
  player_id       TEXT NOT NULL,
  agent_id        TEXT NOT NULL,
  event_type      TEXT NOT NULL,
  event_data      TEXT,
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK(status IN ('pending','resolved','expired')),
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at      TEXT NOT NULL,
  resolved_choice TEXT DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS idx_crew_events_player ON crew_events (player_id, status);
CREATE INDEX IF NOT EXISTS idx_crew_events_expires ON crew_events (expires_at, status);

-- ── Girlfriend Events (028) ──────────────────────────────
CREATE TABLE IF NOT EXISTS girlfriend_events (
  id              TEXT NOT NULL PRIMARY KEY,
  player_id       TEXT NOT NULL,
  agent_id        TEXT NOT NULL,
  event_type      TEXT NOT NULL,
  event_data      TEXT,
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK(status IN ('pending','resolved','expired')),
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at      TEXT NOT NULL,
  resolved_choice TEXT DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS idx_gf_events_player ON girlfriend_events (player_id, status);
CREATE INDEX IF NOT EXISTS idx_gf_events_expires ON girlfriend_events (expires_at, status);

-- ── Spot Reputation (030) ─────────────────────────────────
CREATE TABLE IF NOT EXISTS spot_reputation (
  id              TEXT NOT NULL PRIMARY KEY,
  spot_id         TEXT NOT NULL,
  player_id       TEXT NOT NULL,
  reputation      INTEGER NOT NULL DEFAULT 50,
  violence_events INTEGER NOT NULL DEFAULT 0,
  clean_deals     INTEGER NOT NULL DEFAULT 0,
  last_updated    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_spot_player ON spot_reputation (spot_id, player_id);
CREATE INDEX IF NOT EXISTS idx_spot_rep_player ON spot_reputation (player_id);

-- ── Financial Heat (030) ──────────────────────────────────
CREATE TABLE IF NOT EXISTS financial_heat (
  id                        TEXT NOT NULL PRIMARY KEY,
  player_id                 TEXT NOT NULL UNIQUE,
  financial_heat            REAL NOT NULL DEFAULT 0.00,
  large_transactions        INTEGER NOT NULL DEFAULT 0,
  unexplained_wealth_weeks  INTEGER NOT NULL DEFAULT 0,
  irs_investigation_active  INTEGER NOT NULL DEFAULT 0,
  irs_case_strength         REAL NOT NULL DEFAULT 0.00,
  last_assessed             TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_fin_heat_player ON financial_heat (player_id);

-- ── Witnesses (030) ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS witnesses (
  id                       TEXT NOT NULL PRIMARY KEY,
  event_type               TEXT NOT NULL,
  event_id                 TEXT DEFAULT NULL,
  player_id                TEXT NOT NULL,
  witness_agent_id         TEXT DEFAULT NULL,
  witness_data             TEXT,
  courage                  INTEGER NOT NULL DEFAULT 50,
  bribability              INTEGER NOT NULL DEFAULT 50,
  intimidation_threshold   INTEGER NOT NULL DEFAULT 50,
  status                   TEXT NOT NULL DEFAULT 'alive'
                           CHECK(status IN ('alive','bribed','intimidated','eliminated','testified')),
  testimony_strength       REAL NOT NULL DEFAULT 3.00,
  created_at               TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at               TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_witnesses_player ON witnesses (player_id, status);
CREATE INDEX IF NOT EXISTS idx_witnesses_expires ON witnesses (expires_at, status);

-- ── Informants (031) ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS informants (
  id                TEXT NOT NULL PRIMARY KEY,
  player_id         TEXT NOT NULL,
  target_player_id  TEXT DEFAULT NULL,
  target_agent_id   TEXT DEFAULT NULL,
  informant_agent_id TEXT NOT NULL,
  weekly_cost       INTEGER NOT NULL DEFAULT 500,
  intel_quality     REAL NOT NULL DEFAULT 0.70,
  status            TEXT NOT NULL DEFAULT 'active'
                    CHECK(status IN ('active','discovered','burned','released')),
  last_intel_at     TEXT DEFAULT NULL,
  created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_informants_player ON informants (player_id, status);
CREATE INDEX IF NOT EXISTS idx_informants_target ON informants (target_agent_id, status);

-- ── Federal Task Forces (032) ─────────────────────────────
CREATE TABLE IF NOT EXISTS federal_task_forces (
  id                  TEXT NOT NULL PRIMARY KEY,
  target_player_id    TEXT NOT NULL,
  agents              TEXT DEFAULT NULL,
  case_strength       REAL NOT NULL DEFAULT 0,
  financial_evidence  REAL NOT NULL DEFAULT 0,
  status              TEXT NOT NULL DEFAULT 'active'
                      CHECK(status IN ('active','dissolved','convicted')),
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ftf_target ON federal_task_forces (target_player_id, status);

-- ── Cartel Tributes (032) ─────────────────────────────────
CREATE TABLE IF NOT EXISTS cartel_tributes (
  id          TEXT NOT NULL PRIMARY KEY,
  player_id   TEXT NOT NULL,
  cartel      TEXT NOT NULL,
  tribute_pct REAL NOT NULL DEFAULT 0.12,
  last_paid   TEXT DEFAULT NULL,
  debt        REAL NOT NULL DEFAULT 0,
  status      TEXT NOT NULL DEFAULT 'active'
              CHECK(status IN ('active','delinquent','hostile')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tribute_player ON cartel_tributes (player_id, status);

-- ── Bounties (032) ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS bounties (
  id               TEXT NOT NULL PRIMARY KEY,
  target_player_id TEXT NOT NULL,
  source_type      TEXT NOT NULL
                   CHECK(source_type IN ('rival','cartel','cop','player')),
  source_id        TEXT DEFAULT NULL,
  bounty_amount    INTEGER NOT NULL DEFAULT 0,
  status           TEXT NOT NULL DEFAULT 'active'
                   CHECK(status IN ('active','claimed','expired')),
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at       TEXT DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS idx_bounty_target ON bounties (target_player_id, status);

-- ── Cartel Wars (032) ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS cartel_wars (
  id                TEXT NOT NULL PRIMARY KEY,
  faction_a         TEXT NOT NULL,
  faction_b         TEXT NOT NULL,
  affected_cities   TEXT DEFAULT NULL,
  supply_disruption TEXT DEFAULT NULL,
  price_modifier    TEXT DEFAULT NULL,
  started_at        TEXT NOT NULL DEFAULT (datetime('now')),
  ends_at           TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'active'
                    CHECK(status IN ('active','ceasefire','resolved')),
  winner            TEXT DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS idx_war_status ON cartel_wars (status);

-- ── Player-Org Trade Patterns (034) ──────────────────────
CREATE TABLE IF NOT EXISTS player_org_trade_patterns (
  id          TEXT NOT NULL PRIMARY KEY,
  player_id   TEXT NOT NULL,
  org_id      TEXT NOT NULL,
  city        TEXT NOT NULL,
  drug_type   TEXT NOT NULL,
  action      TEXT NOT NULL
              CHECK(action IN ('buy','sell_retail','sell_wholesale')),
  quantity    INTEGER NOT NULL DEFAULT 0,
  revenue     REAL NOT NULL DEFAULT 0,
  recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE,
  FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_ptp_player_org ON player_org_trade_patterns (player_id, org_id);
CREATE INDEX IF NOT EXISTS idx_ptp_recorded ON player_org_trade_patterns (recorded_at);

-- ── Player Conflicts (035) ───────────────────────────────
CREATE TABLE IF NOT EXISTS player_conflicts (
  id                        TEXT NOT NULL PRIMARY KEY,
  aggressor_id              TEXT NOT NULL,
  defender_id               TEXT NOT NULL,
  city                      TEXT NOT NULL,
  first_blood_action        TEXT NOT NULL,
  aggressor_ring            TEXT NOT NULL,
  defender_ring             TEXT NOT NULL,
  ring_diff                 INTEGER NOT NULL DEFAULT 0,
  aggressor_offensive_count INTEGER NOT NULL DEFAULT 1,
  defender_offensive_count  INTEGER NOT NULL DEFAULT 0,
  status                    TEXT NOT NULL DEFAULT 'active'
                            CHECK(status IN ('active','cooling','resolved')),
  sympathy_applied          INTEGER NOT NULL DEFAULT 0,
  started_at                TEXT NOT NULL DEFAULT (datetime('now')),
  last_action_at            TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at               TEXT DEFAULT NULL,
  FOREIGN KEY (aggressor_id) REFERENCES players(id) ON DELETE CASCADE,
  FOREIGN KEY (defender_id) REFERENCES players(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_pc_aggressor ON player_conflicts (aggressor_id);
CREATE INDEX IF NOT EXISTS idx_pc_defender ON player_conflicts (defender_id);
CREATE INDEX IF NOT EXISTS idx_pc_status ON player_conflicts (status);

-- ── Property Cash (037) ──────────────────────────────────
CREATE TABLE IF NOT EXISTS property_cash (
  id                TEXT NOT NULL PRIMARY KEY,
  player_id         TEXT NOT NULL,
  property_asset_id TEXT NOT NULL,
  amount            REAL NOT NULL DEFAULT 0,
  updated_at        TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE,
  FOREIGN KEY (property_asset_id) REFERENCES player_assets(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_player_property ON property_cash (player_id, property_asset_id);
CREATE INDEX IF NOT EXISTS idx_property_cash_player ON property_cash (player_id);

-- ── Place Messages (046) ─────────────────────────────────
CREATE TABLE IF NOT EXISTS place_messages (
  id            TEXT NOT NULL PRIMARY KEY,
  location_type TEXT NOT NULL
                CHECK(location_type IN ('street','venue','spot','stash_house')),
  location_id   TEXT DEFAULT NULL,
  city          TEXT NOT NULL,
  sender_id     TEXT NOT NULL,
  sender_type   TEXT NOT NULL CHECK(sender_type IN ('player','agent')),
  sender_name   TEXT NOT NULL,
  content       TEXT NOT NULL,
  message_type  TEXT DEFAULT 'dialogue'
                CHECK(message_type IN ('dialogue','action','system')),
  context_tag   TEXT DEFAULT NULL,
  expires_at    TEXT NOT NULL,
  created_at    TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pm_location ON place_messages (city, location_type, location_id, created_at);
CREATE INDEX IF NOT EXISTS idx_pm_expires ON place_messages (expires_at);
CREATE INDEX IF NOT EXISTS idx_pm_sender ON place_messages (sender_id, created_at);

-- ── WU Transfers (048) ───────────────────────────────────
CREATE TABLE IF NOT EXISTS wu_transfers (
  id              TEXT NOT NULL PRIMARY KEY,
  sender_id       TEXT NOT NULL,
  sender_type     TEXT NOT NULL CHECK(sender_type IN ('player','agent')),
  receiver_id     TEXT NOT NULL,
  receiver_type   TEXT NOT NULL CHECK(receiver_type IN ('player','agent')),
  amount_sent     REAL NOT NULL,
  amount_received REAL NOT NULL,
  fee             REAL NOT NULL,
  city_sent       TEXT NOT NULL,
  status          TEXT DEFAULT 'pending'
                  CHECK(status IN ('pending','picked_up','expired','cancelled')),
  sent_at         TEXT NOT NULL DEFAULT (datetime('now')),
  picked_up_at    TEXT DEFAULT NULL,
  expires_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wu_receiver ON wu_transfers (receiver_id, status);
CREATE INDEX IF NOT EXISTS idx_wu_sender ON wu_transfers (sender_id, status);
CREATE INDEX IF NOT EXISTS idx_wu_expires ON wu_transfers (expires_at, status);

-- ── AI Dealer Slots (ai-brain-schema) ─────────────────────
CREATE TABLE IF NOT EXISTS ai_dealer_slots (
  slot_index       INTEGER NOT NULL PRIMARY KEY,
  player_id        TEXT DEFAULT NULL,
  persona_hash     TEXT DEFAULT NULL,
  lineage_id       TEXT DEFAULT NULL,
  spawned_at       TEXT DEFAULT NULL,
  died_at          TEXT DEFAULT NULL,
  death_cause      TEXT DEFAULT NULL,
  respawn_at       TEXT DEFAULT NULL,
  achievement_tier TEXT DEFAULT 'street'
                   CHECK(achievement_tier IN ('street','mid_level','established','kingpin'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_slots_player ON ai_dealer_slots (player_id);

-- ── AI Lineage (ai-brain-schema) ──────────────────────────
CREATE TABLE IF NOT EXISTS ai_lineage (
  id                    TEXT NOT NULL PRIMARY KEY,
  dynasty_id            TEXT NOT NULL,
  generation            INTEGER NOT NULL DEFAULT 1,
  player_id             TEXT NOT NULL,
  predecessor_player_id TEXT DEFAULT NULL,
  predecessor_name      TEXT DEFAULT NULL,
  death_cause           TEXT DEFAULT NULL,
  relationship          TEXT DEFAULT 'fresh'
                        CHECK(relationship IN ('fresh','younger_sibling','cousin','protege','child')),
  inherited_city        TEXT DEFAULT NULL,
  inherited_connections INTEGER NOT NULL DEFAULT 0,
  legacy_awareness      TEXT DEFAULT NULL,
  achievement_tier      TEXT DEFAULT 'street'
                        CHECK(achievement_tier IN ('street','mid_level','established','kingpin')),
  created_at            TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_dynasty ON ai_lineage (dynasty_id);
CREATE INDEX IF NOT EXISTS idx_lineage_player ON ai_lineage (player_id);

-- ── Player Memories (ai-brain-schema) ─────────────────────
CREATE TABLE IF NOT EXISTS player_memories (
  id               TEXT NOT NULL PRIMARY KEY,
  subject_id       TEXT NOT NULL,
  target_id        TEXT DEFAULT NULL,
  event_type       TEXT NOT NULL,
  content          TEXT NOT NULL,
  trust_delta      REAL NOT NULL DEFAULT 0,
  importance       INTEGER NOT NULL DEFAULT 5,
  is_traumatic     INTEGER NOT NULL DEFAULT 0,
  city             TEXT DEFAULT NULL,
  embedding        TEXT DEFAULT NULL,
  occurrence_count INTEGER NOT NULL DEFAULT 1,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (subject_id) REFERENCES players(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_subject ON player_memories (subject_id);
CREATE INDEX IF NOT EXISTS idx_subject_target ON player_memories (subject_id, target_id);
CREATE INDEX IF NOT EXISTS idx_player_memories_subject ON player_memories (subject_id);
CREATE INDEX IF NOT EXISTS idx_player_memories_target ON player_memories (target_id);

-- ── Player Relationships (ai-brain-schema) ────────────────
CREATE TABLE IF NOT EXISTS player_relationships (
  id                TEXT NOT NULL PRIMARY KEY,
  player_a_id       TEXT NOT NULL,
  player_b_id       TEXT NOT NULL,
  trust_score       REAL NOT NULL DEFAULT 0,
  total_encounters  INTEGER NOT NULL DEFAULT 0,
  last_encounter_at TEXT DEFAULT NULL,
  status            TEXT NOT NULL DEFAULT 'stranger'
                    CHECK(status IN ('stranger','acquaintance','associate','partner','rival','enemy')),
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (player_a_id) REFERENCES players(id) ON DELETE CASCADE,
  FOREIGN KEY (player_b_id) REFERENCES players(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pair ON player_relationships (player_a_id, player_b_id);

-- ── Connections (connection-system-schema) ─────────────────
CREATE TABLE IF NOT EXISTS connections (
  id                TEXT NOT NULL PRIMARY KEY,
  entity_a_id       TEXT NOT NULL,
  entity_a_type     TEXT NOT NULL CHECK(entity_a_type IN ('player','agent')),
  entity_b_id       TEXT NOT NULL,
  entity_b_type     TEXT NOT NULL CHECK(entity_b_type IN ('player','agent')),
  connection_type   TEXT NOT NULL
                    CHECK(connection_type IN (
                      'supplier','buyer','crew','lawyer','cop','corrupt_cop',
                      'girlfriend','hitman','snitch','family','companion',
                      'parole_officer','public_defender','informant','civilian'
                    )),
  city              TEXT NOT NULL,
  trust_score       REAL NOT NULL DEFAULT 0.00,
  status            TEXT NOT NULL DEFAULT 'active'
                    CHECK(status IN ('active','cold','burned','lost','dormant')),
  introduced_by     TEXT DEFAULT NULL,
  formation_type    TEXT NOT NULL DEFAULT 'manual'
                    CHECK(formation_type IN (
                      'registration','tier_up','introduction','proximity',
                      'reputation','ear_surfaced','forced','manual'
                    )),
  metadata          TEXT DEFAULT NULL,
  last_interaction  TEXT DEFAULT NULL,
  total_interactions INTEGER NOT NULL DEFAULT 0,
  created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_conn_entity_a ON connections (entity_a_id, entity_a_type);
CREATE INDEX IF NOT EXISTS idx_conn_entity_b ON connections (entity_b_id, entity_b_type);
CREATE INDEX IF NOT EXISTS idx_conn_type ON connections (connection_type);
CREATE INDEX IF NOT EXISTS idx_conn_city ON connections (city);
CREATE INDEX IF NOT EXISTS idx_conn_status ON connections (status);
CREATE INDEX IF NOT EXISTS idx_conn_introduced_by ON connections (introduced_by);

-- ── Connection Memories (connection-system-schema) ─────────
CREATE TABLE IF NOT EXISTS connection_memories (
  id            TEXT NOT NULL PRIMARY KEY,
  connection_id TEXT NOT NULL,
  event_type    TEXT NOT NULL,
  content       TEXT NOT NULL,
  trust_delta   REAL NOT NULL DEFAULT 0,
  importance    INTEGER NOT NULL DEFAULT 5,
  is_traumatic  INTEGER NOT NULL DEFAULT 0,
  actor_id      TEXT DEFAULT NULL,
  city          TEXT DEFAULT NULL,
  embedding     TEXT DEFAULT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_cmem_connection ON connection_memories (connection_id);
CREATE INDEX IF NOT EXISTS idx_cmem_event ON connection_memories (event_type);
CREATE INDEX IF NOT EXISTS idx_cmem_actor ON connection_memories (actor_id);

-- ── Player Skills (player-skills-schema) ──────────────────
CREATE TABLE IF NOT EXISTS player_skills (
  id          TEXT NOT NULL PRIMARY KEY,
  player_id   TEXT NOT NULL,
  skill_name  TEXT NOT NULL,
  level       REAL NOT NULL DEFAULT 0.00,
  xp          REAL NOT NULL DEFAULT 0.00,
  created_at  TEXT DEFAULT (datetime('now')),
  updated_at  TEXT DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_player_skill ON player_skills (player_id, skill_name);
CREATE INDEX IF NOT EXISTS idx_player_skills_player ON player_skills (player_id);
