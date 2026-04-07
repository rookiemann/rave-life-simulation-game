/**
 * RaveLifePlugin — GamePlugin implementation for Rave Life.
 * Bridges the AI Character Engine with the MySQL game database.
 * 10 archetypes across 9 cities + prison.
 */

import type {
  GamePlugin, ArchetypeDefinition, ToolDefinition, GameState,
  CharacterProprioception, CharacterDefinition, GameEvent,
  AgentDecisionResult, HierarchyDefinition,
} from '../engine-shim/index.js';
import type { ToolExecutorFn } from '../engine-shim/index.js';
import { getPool, closePool } from '../db/sqlite.js';
import * as Q from '../db/queries.js';
import { onSlowTick as handleSlowTick } from '../handlers.js';
import {
  CITIES, EVENT_ENERGY, MEMORY_IMPORTANCE, DEMAND_POOLS,
  CITY_CONFIG, CITY_SELL_PRICES,
} from '../config/game.js';
import { AGENT_TYPES } from '../config/agents.js';
import { getHour, formatTime } from '../sim/sim-clock.js';
import { getCopPrompt } from '../config/cop-prompts.js';
import type { City } from '../config/game.js';
import type { AgentType } from '../config/agents.js';
import type { CopRank, CopAttitude } from '../db/agent-state.js';
import type { Agent, Player } from '../db/models.js';
import type { Engine } from '../engine-shim/index.js';
import { setEngine as setMessageEngine } from '../handlers/message-responder.js';
import { setEngine as setSchedulerEngine } from '../handlers/agent-scheduler.js';
import { setEngine as setMemoryEngine } from '../handlers/memory-bridge.js';
import {
  getConnectionsByEntity, getConnectionMemories, getTraumaticMemories,
} from '../db/connection-queries.js';
import type { ConnectionMemory } from '../db/models.js';
import { getProprioceptionLimits } from '../config/providers.js';
import { buildAgentStrategicNudges } from '../engine/agent-nudges.js';

// ── Archetypes ────────────────────────────────────────────

const ARCHETYPES: ArchetypeDefinition[] = [
  {
    id: 'cop',
    name: 'Narcotics Detective',
    description: 'Law enforcement officer who investigates drug dealers, builds cases, and makes arrests.',
    defaultIdentity: {
      personality: 'Methodical and patient. Prefers building strong cases before acting.',
      backstory: 'Years on the force, knows the streets.',
      goals: ['Build cases against drug dealers', 'Bring criminals to justice'],
      traits: ['methodical', 'patient', 'determined'],
    },
  },
  {
    id: 'snitch',
    name: 'Informant',
    description: 'Plays both sides, feeds information to cops while staying embedded in the streets.',
    defaultIdentity: {
      personality: 'Cunning and self-serving. Survives by staying useful.',
      backstory: 'Got caught once, turned informant to stay free.',
      goals: ['Stay alive', 'Keep heat low by selling information'],
      traits: ['cunning', 'self-serving', 'paranoid'],
    },
  },
  {
    id: 'crime_boss',
    name: 'Crime Boss',
    description: 'Competing drug dealer who protects territory and expands operations.',
    defaultIdentity: {
      personality: 'Aggressive and territorial. Protects what is theirs.',
      backstory: 'Built a territory from nothing.',
      goals: ['Expand territory', 'Undercut competitors', 'Stay ahead'],
      traits: ['aggressive', 'territorial', 'street-smart'],
    },
  },
  {
    id: 'girlfriend',
    name: 'Girlfriend',
    description: 'Romantic partner who observes, worries, and may leave if things get too dangerous.',
    defaultIdentity: {
      personality: 'Emotional and observant. Cares deeply but fears the life.',
      backstory: 'Fell for someone in the game.',
      goals: ['Keep partner safe', 'Have a normal life'],
      traits: ['emotional', 'observant', 'loyal'],
    },
  },
  {
    id: 'lawyer',
    name: 'Criminal Defense Lawyer',
    description: 'Provides legal services: heat reduction, case interference, plea negotiations.',
    defaultIdentity: {
      personality: 'Professional and calculating. Always takes the fee first.',
      backstory: 'Made a career defending the indefensible.',
      goals: ['Protect clients', 'Maximize fees'],
      traits: ['professional', 'calculating', 'effective'],
    },
  },
  {
    id: 'supplier',
    name: 'Drug Supplier',
    description: 'Provides product to dealers. L1/L2/L3 hierarchy with different access levels.',
    defaultIdentity: {
      personality: 'Cold and businesslike. Reliability matters above all.',
      backstory: 'Worked up through the supply chain.',
      goals: ['Maximize profit', 'Minimize exposure', 'Build reliable network'],
      traits: ['businesslike', 'cautious', 'calculating'],
    },
  },
  {
    id: 'family',
    name: 'Family Member',
    description: 'Concerned family member who worries and may confront the player.',
    defaultIdentity: {
      personality: 'Concerned and loving but increasingly desperate.',
      backstory: 'Noticed something is wrong but does not know the details.',
      goals: ['Keep loved one safe', 'Get them out of the life'],
      traits: ['concerned', 'loving', 'persistent'],
    },
  },
  {
    id: 'companion',
    name: 'Companion',
    description: "Player's right hand. Scouts, runs errands, shares intel. Has their own judgment.",
    defaultIdentity: {
      personality: "Loyal but independent. Watches the player's back.",
      backstory: 'Been in the game together from day one.',
      goals: ['Support partner', 'Stay alive', 'Keep operations smooth'],
      traits: ['loyal', 'street-smart', 'resourceful'],
    },
  },
  {
    id: 'crew_member',
    name: 'Crew Member',
    description: 'Hired muscle, runner, lookout, or specialist. Follows orders but has a breaking point.',
    defaultIdentity: {
      personality: 'Reliable worker with a price. Loyal if treated right.',
      backstory: 'From the streets, looking for steady work in the game.',
      goals: ['Get paid', 'Stay alive', 'Move up'],
      traits: ['dependable', 'street-smart', 'pragmatic'],
    },
  },
  {
    id: 'hitman',
    name: 'Hitman',
    description: 'Contract killer. Professional, precise, no loyalty beyond the paycheck.',
    defaultIdentity: {
      personality: 'Ice cold and methodical. No emotion, just business.',
      backstory: 'Nobody knows where he came from. He just appeared one day.',
      goals: ['Complete contracts', 'Get paid', 'Leave no trace'],
      traits: ['ice-cold', 'methodical', 'professional'],
    },
  },
  {
    id: 'chemical_supplier',
    name: 'Chemical Supplier',
    description: 'Supplies precursors for GHB production. Scientific, cautious, teaches chemistry.',
    defaultIdentity: {
      personality: 'Clinical and careful. Screens buyers meticulously.',
      backstory: 'Runs a chemical supply front. Knows every formula.',
      goals: ['Supply precursors', 'Maintain low profile', 'Screen buyers'],
      traits: ['scientific', 'cautious', 'methodical'],
    },
  },
  {
    id: 'corrupt_vet',
    name: 'Corrupt Veterinarian',
    description: 'Diverts ketamine from clinic supply. Teaches cooking techniques.',
    defaultIdentity: {
      personality: 'Nervous but competent. Gambling debts keep him in the game.',
      backstory: 'Licensed vet with a gambling problem.',
      goals: ['Pay debts', 'Keep license', 'Stay out of prison'],
      traits: ['nervous', 'knowledgeable', 'desperate'],
    },
  },
  {
    id: 'corrupt_doctor',
    name: 'Corrupt Doctor',
    description: 'Writes fraudulent prescriptions from pain clinic. Teaches charm.',
    defaultIdentity: {
      personality: 'Charming and well-connected but terrified of losing everything.',
      backstory: 'Started writing extra scripts, now in too deep.',
      goals: ['Maintain lifestyle', 'Avoid DEA', 'Keep quiet'],
      traits: ['charming', 'fearful', 'connected'],
    },
  },
];

// ── Plugin ────────────────────────────────────────────────

export class RaveLifePlugin implements GamePlugin {
  id = 'rave-life';
  name = 'Rave Life - 90s Drug Empire';

  private tools: Array<{ definition: ToolDefinition; executor: ToolExecutorFn }> = [];
  private characters: CharacterDefinition[] = [];
  private engineRef: Engine | null = null;

  /**
   * Pass engine reference to all handlers that need LLM access.
   */
  setEngine(engine: Engine): void {
    this.engineRef = engine;
    setMessageEngine(engine);
    setSchedulerEngine(engine);
    setMemoryEngine(engine);
  }

  async initialize(): Promise<void> {
    // Verify MySQL connection
    const pool = getPool();
    await pool.query('SELECT 1');
  }

  async shutdown(): Promise<void> {
    await closePool();
  }

  getArchetypes(): ArchetypeDefinition[] {
    return ARCHETYPES;
  }

  setTools(tools: Array<{ definition: ToolDefinition; executor: ToolExecutorFn }>): void {
    this.tools = tools;
  }

  setCharacters(chars: CharacterDefinition[]): void {
    this.characters = chars;
  }

  getTools(): Array<{ definition: ToolDefinition; executor: ToolExecutorFn }> {
    return this.tools;
  }

  getInitialCharacters(): CharacterDefinition[] {
    return this.characters;
  }

  getGameState(): GameState {
    const now = Date.now();
    const gameHour = getHour(); // Real-time (1 game day = 1 real day)

    return {
      worldTime: now,
      location: 'The World',
      nearbyEntities: CITIES.map(c => c),
      recentEvents: [
        `Game time: hour ${gameHour}`,
        `Cities active: ${CITIES.length}`,
      ],
      custom: {
        gameHour,
        cities: CITIES,
      },
    };
  }

  getProprioception(characterId: string): CharacterProprioception {
    return {
      currentAction: 'idle',
      location: 'unknown',
      inventory: [],
      status: ['active'],
      energy: 0.5,
      custom: { characterId },
    };
  }

  async getProprioceptionAsync(characterId: string): Promise<CharacterProprioception> {
    const agent = await Q.getAgent(characterId);
    if (!agent) {
      return this.getProprioception(characterId);
    }

    const agentState = agent.agent_state ? JSON.parse(agent.agent_state) : {};
    const limits = getProprioceptionLimits();
    const targetPlayerId = agent.primary_player_id;
    let playerInfo: Record<string, unknown> = {};

    if (targetPlayerId) {
      const player = await Q.getPlayer(targetPlayerId);
      if (player) {
        const agentType = agent.agent_type as AgentType;
        const config = AGENT_TYPES[agentType];
        if (config) {
          playerInfo = buildVisiblePlayerInfo(player, config.context_rules.sees);
        }
      }
    }

    // Memory context from engine
    let memoryContext: Record<string, unknown> = {};
    if (this.engineRef && targetPlayerId) {
      try {
        const ctx = this.engineRef.memory.getContext(characterId, targetPlayerId);
        memoryContext = {
          recentMemories: ctx.episodicMemories
            .filter(m => !m.isPermanent)
            .slice(0, limits.maxMemories)
            .map(m => m.content),
          traumaticMemories: ctx.episodicMemories
            .filter(m => m.isPermanent)
            .slice(0, Math.ceil(limits.maxMemories / 2))
            .map(m => m.content),
        };
      } catch {
        // Engine memory not available — continue without it
      }
    }

    // Recent message history
    let messageHistory: string[] = [];
    if (targetPlayerId) {
      try {
        const messages = await Q.getMessages(targetPlayerId, characterId, Math.min(15, limits.maxSocialRecs));
        messageHistory = messages.map(m =>
          `${m.from_type === 'player' ? 'Player' : 'You'}: ${m.content}`
        );
      } catch {
        // Messages not available
      }
    }

    // Transaction count for relationship depth
    let transactionCount = 0;
    if (targetPlayerId) {
      try {
        transactionCount = await Q.countTransactions(targetPlayerId);
      } catch {
        // Not available
      }
    }

    // World awareness — cop presence and market conditions
    let worldAwareness: Record<string, unknown> = {};
    if (agent.city) {
      try {
        const cops = await Q.getAgentsByArchetypeInCity('cop', agent.city);
        const rivals = await Q.getAgentsByArchetypeInCity('crime_boss', agent.city);
        const marketStates = await Q.getCityMarketStates(agent.city);

        worldAwareness = {
          copPresenceInCity: cops.length,
          rivalActivityLevel: rivals.length > 8 ? 'aggressive' : rivals.length > 4 ? 'active' : 'calm',
          marketConditions: Object.fromEntries(
            marketStates.map(ms => [ms.drug_type, { supply: ms.daily_supply, demand: ms.daily_demand }])
          ),
        };
      } catch {
        // World data not available
      }
    }

    // Pending threats
    let pendingThreats: string[] = [];
    if (targetPlayerId) {
      try {
        const activeCase = await Q.getActiveCase(targetPlayerId);
        if (activeCase) pendingThreats.push(`Active case: ${activeCase.stage} (strength ${activeCase.case_strength})`);
      } catch {
        // Not available
      }
    }

    // Connection memories — fetch key memories from unified connection system
    let connectionMemoriesContext: Record<string, string[]> = {};
    try {
      const connections = await getConnectionsByEntity(characterId, 'agent', { status: 'active' });
      for (const conn of connections.slice(0, limits.maxLocalConnections)) {
        const connType = conn.connection_type;
        // Get traumatic memories (always full weight) + recent important memories
        const traumatic = await getTraumaticMemories(conn.id);
        const recent = await getConnectionMemories(conn.id, 5);

        // Apply recency weighting to non-traumatic memories
        // Paranoia > 60: negative/threat memories weighted 2x
        const agentParanoia = agentState.persona?.traits?.paranoia ?? 50;
        const now = Date.now();
        const weighted = recent
          .filter(m => !m.is_traumatic)
          .map(m => {
            const ageMs = now - new Date(m.created_at).getTime();
            const ageHours = ageMs / (1000 * 60 * 60);
            let weight = ageHours < 1 ? 1.0 : ageHours < 24 ? 0.7 : 0.5;
            // High paranoia weights negative memories more heavily
            if (agentParanoia > 60 && m.trust_delta < 0) {
              weight *= 2.0;
            }
            return { ...m, effectiveScore: m.importance * weight };
          })
          .sort((a, b) => b.effectiveScore - a.effectiveScore)
          .slice(0, limits.maxMemories > 10 ? 8 : 3);

        const memories = [
          ...traumatic.slice(0, limits.maxMemories > 10 ? 5 : 2).map(m => m.content),
          ...weighted.map(m => m.content),
        ];

        if (memories.length > 0) {
          if (!connectionMemoriesContext[connType]) connectionMemoriesContext[connType] = [];
          connectionMemoriesContext[connType].push(...memories);
        }
      }
    } catch {
      // Connection memories not available
    }

    return {
      currentAction: agentState.current_action ?? 'idle',
      location: agent.city ?? 'unknown',
      inventory: [],
      status: [agent.status],
      energy: agentState.energy ?? 0.5,
      custom: {
        agentType: agent.agent_type,
        agentId: agent.id,
        ownHeat: agent.heat,
        ownCash: agent.cash,
        // Phase 3: cop-specific proprioception
        copRank: agentState.rank ?? null,
        copAttitude: agentState.attitude ?? null,
        copDepartment: agentState.department ?? null,
        coverIdentity: agentState.cover_identity ?? null,
        coverIntact: agentState.cover_intact ?? null,
        corruptionLevel: agentState.corruption_level ?? 0,
        iaHeat: agentState.ia_heat ?? 0,
        loyalty: agent.loyalty_to_player,
        caseStrength: agentState.case_strength ?? 0,
        warrantStatus: agentState.warrant_active ? 'active' : 'none',
        territoryStrength: agentState.territory_strength ?? 0,
        sourceLevel: agentState.source_level ?? null,
        drugFocus: agentState.drug_focus ?? null,
        ...playerInfo,
        // Memory context
        ...memoryContext,
        messageHistory,
        transactionCount,
        // Connection memories
        connectionMemories: connectionMemoriesContext,
        // World awareness
        ...worldAwareness,
        pendingThreats,
      },
    };
  }

  getWorldRules(): string {
    return `You are an NPC in Rave Life, a 1990s drug empire simulation set across 9 cities: Amsterdam, Medellín, Tijuana, Miami, Houston, New York, Chicago, Los Angeles, and Detroit.

RULES:
- You MUST choose exactly ONE tool/action per turn. No multi-step plans.
- Be concise. The situation and your personality determine your action.
- Consider heat levels seriously — high heat means high risk for everyone.
- Your memories inform your decisions. Recent events matter most.
- If the situation doesn't warrant action, use do_nothing.
- Never break character. Stay in the 1990s setting.
- The phone/SMS is how you communicate — keep messages brief and in character.
- 1 game day = 1 real day. Time moves at real-world speed.`;
  }

  getEventTypes(): string[] {
    return Object.keys(EVENT_ENERGY);
  }

  scoreImportance(characterId: string, event: GameEvent): number | undefined {
    if (event.type && event.type in MEMORY_IMPORTANCE) {
      return MEMORY_IMPORTANCE[event.type];
    }
    return undefined;
  }

  getHierarchyDefinitions(): HierarchyDefinition[] {
    const hierarchies: HierarchyDefinition[] = [];

    for (const city of CITIES) {
      const config = CITY_CONFIG[city];

      // Drug supply chain hierarchy per city
      hierarchies.push({
        factionId: `supply_chain_${city}`,
        factionName: `${config.label} Supply Chain`,
        ranks: [
          { level: 1, name: 'Street Dealer', maxMembers: 50 },
          { level: 2, name: 'Middleman', maxMembers: 20 },
          { level: 3, name: 'Wholesaler', maxMembers: 12 },
          { level: 4, name: 'Distributor', maxMembers: 6 },
          { level: 5, name: 'Importer', maxMembers: 3 },
        ],
      });

      // Municipal law enforcement hierarchy per city
      hierarchies.push({
        factionId: `law_enforcement_${city}`,
        factionName: `${config.label} Law Enforcement`,
        ranks: [
          { level: 1, name: 'Beat Cop', maxMembers: 12 },
          { level: 2, name: 'Detective', maxMembers: 6 },
          { level: 3, name: 'Lead Detective', maxMembers: 2 },
          { level: 4, name: 'Police Chief', maxMembers: 1 },
          { level: 2, name: 'Undercover', maxMembers: 2 },
        ],
      });

      // Venue/nightlife hierarchy per city
      hierarchies.push({
        factionId: `venue_${city}`,
        factionName: `${config.label} Nightlife`,
        ranks: [
          { level: 1, name: 'Staff', maxMembers: 15 },
          { level: 2, name: 'Promoter', maxMembers: 10 },
          { level: 3, name: 'Venue Manager', maxMembers: 6 },
          { level: 4, name: 'Lieutenant', maxMembers: 2 },
          { level: 5, name: 'Boss', maxMembers: 1 },
        ],
      });
    }

    // DEA hierarchy (global)
    hierarchies.push({
      factionId: 'dea',
      factionName: 'Drug Enforcement Administration',
      ranks: [
        { level: 1, name: 'Field Agent', maxMembers: 5 },
        { level: 2, name: 'Case Agent', maxMembers: 3 },
        { level: 3, name: 'Special Agent', maxMembers: 3 },
        { level: 3, name: 'DEA Undercover', maxMembers: 2 },
        { level: 4, name: 'Regional Director', maxMembers: 1 },
      ],
    });

    // Interpol hierarchy (global)
    hierarchies.push({
      factionId: 'interpol',
      factionName: 'Interpol',
      ranks: [
        { level: 1, name: 'Liaison Officer', maxMembers: 5 },
        { level: 2, name: 'Undercover Operative', maxMembers: 2 },
        { level: 3, name: 'Coordinator', maxMembers: 1 },
      ],
    });

    // Internal Affairs (global)
    hierarchies.push({
      factionId: 'internal_affairs',
      factionName: 'Internal Affairs',
      ranks: [
        { level: 1, name: 'IA Investigator', maxMembers: 5 },
      ],
    });

    return hierarchies;
  }

  beforeDecision(characterId: string, request: any): boolean | void {
    // Inject game-specific variables into the system prompt context
    if (request.proprioception?.custom) {
      const c = request.proprioception.custom;
      request.systemPromptVars = {
        // Universal agent vars
        name: c.agentName ?? 'unknown',
        city: c.agentCity ?? 'unknown',
        target_heat: c.targetHeat ?? 'unknown',
        case_strength: c.caseStrength ?? 0,
        warrant_status: c.warrantStatus ?? 'none',
        own_heat: c.ownHeat ?? 0,
        own_cash: c.ownCash ?? 0,
        loyalty: c.loyalty ?? 50,
        territory_strength: c.territoryStrength ?? 0,
        drug_focus: c.drugFocus ?? 'various',
        visible_status: c.visibleStatus ?? 'unknown',
        worry_level: c.targetHeat != null ? Math.min(10, Math.round(c.targetHeat / 10)) : 3,
        source_level: c.sourceLevel ?? 1,
        memories_block: formatMemoriesBlock(c),
        // Supplier-specific vars
        connection_tier: c.connectionTier ?? '?',
        reliability: c.reliability ?? '?',
        total_transactions: c.transactionCount ?? 0,
        // Crime boss vars
        tribute_compliance: c.tributeCompliance ?? '?',
        venue_count: c.venueCount ?? 0,
        known_threats: c.knownThreats ?? 'none',
        // Companion vars
        archetype_type: c.archetypeType ?? '?',
        specialty: c.specialty ?? '?',
        synergy_status: c.synergyStatus ?? '?',
        skill_level: c.skillLevel ?? 0,
        crew_count: c.crewCount ?? 0,
        // Crew vars
        role: c.crewRole ?? '?',
        weekly_wage: c.weeklyWage ?? 0,
        // Hitman vars
        contract_status: c.contractStatus ?? 'no contract',
        target_name: c.targetName ?? 'none',
        payment: c.hitPayment ?? 0,
        success_prob: c.successProb ?? 0,
        // Production supplier vars
        precursor_stock: c.precursorStock ?? 0,
        vial_stock: c.vialStock ?? 0,
        weekly_remaining: c.weeklyRemaining ?? '?',
        currently_busted: c.currentlyBusted ?? 'no',
        under_investigation: c.underInvestigation ?? 'no',
        scripts_written: c.scriptsWritten ?? 0,
        script_limit: c.scriptLimit ?? '?',
        fear_level: c.fearLevel ?? 'low',
        flagged: c.deaFlagged ?? 'no',
        fee_rate: c.feeRate ?? 0,
        // World awareness vars
        cop_count: c.copCountInCity ?? 0,
        rival_count: c.rivalCountInCity ?? 0,
        rival_activity: c.rivalActivityLevel ?? 'calm',
        target_name_player: c.targetName ?? 'unknown',
        target_city: c.targetCity ?? 'unknown',
        target_status: c.targetStatus ?? 'unknown',
        target_rep: c.targetRep ?? 0,
        // Phase 3 cop-specific vars
        cover_identity: c.coverIdentity ?? 'unknown',
        cover_status: c.coverIntact ? 'intact' : 'compromised',
        handler_name: c.handlerName ?? 'unknown',
        trust_level: c.trustLevel ?? 'unknown',
        active_investigations: c.activeInvestigations ?? 'unknown',
        department_size: c.departmentSize ?? 'unknown',
        team_size: c.teamSize ?? 'unknown',
        network_size: c.networkSize ?? 'unknown',
        cross_city_targets: c.crossCityTargets ?? 'none',
        cross_city_intel: c.crossCityIntel ?? 'none',
        current_operation: c.currentOperation ?? 'none',
        network_depth: c.networkDepth ?? 'unknown',
        high_value_targets: c.highValueTargets ?? 'none',
        budget_status: c.budgetStatus ?? 'adequate',
        international_targets: c.internationalTargets ?? 'none',
        cross_border_intel: c.crossBorderIntel ?? 'none',
        cooperation_requests: c.cooperationRequests ?? 'none',
        local_targets: c.localTargets ?? 'none',
        international_flags: c.internationalFlags ?? 'none',
        intel_to_share: c.intelToShare ?? 'none',
        countries_involved: c.countriesInvolved ?? 'unknown',
        officers_under_investigation: c.officersUnderInvestigation ?? 'none',
        ia_heat_target: c.iaHeatTarget ?? 'none',
        ia_heat_level: c.iaHeatLevel ?? 0,
        corruption_indicators: c.corruptionIndicators ?? 'none',
      };

      // Phase 3: Override system prompt for cops based on rank
      if (c.agentType === 'cop' && c.copRank) {
        const rank = c.copRank as CopRank;
        const attitude = (c.copAttitude as CopAttitude) ?? 'by_the_book';
        let copPrompt = getCopPrompt(rank, attitude);

        // Enrich cop prompt with world context
        const copWorldLines: string[] = [];
        if (c.copCountInCity > 0) copWorldLines.push(`Officers in ${c.agentCity}: ${c.copCountInCity}`);
        if (c.rivalCountInCity > 0) copWorldLines.push(`Known criminal organizations: ${c.rivalCountInCity} (activity: ${c.rivalActivityLevel})`);
        if (c.targetName && c.targetName !== 'unknown') {
          copWorldLines.push(`Target: ${c.targetName}, heat ${c.targetHeat ?? '?'}/100, status: ${c.targetStatus ?? '?'}, reputation: ${c.targetRep ?? 0}`);
        }
        if (c.marketConditions && Array.isArray(c.marketConditions)) {
          const drugActivity = c.marketConditions.filter((m: any) => (m.saturation ?? 0) < 0.4);
          if (drugActivity.length > 0) {
            copWorldLines.push(`High-demand drugs in ${c.agentCity}: ${drugActivity.map((m: any) => m.drug_type).join(', ')} — likely active dealing`);
          }
        }
        if (c.activeCityEvents && Array.isArray(c.activeCityEvents)) {
          for (const evt of c.activeCityEvents) {
            copWorldLines.push(`City event: "${evt.title}" — increased activity expected`);
          }
        }
        if (c.innerVoice && Array.isArray(c.innerVoice) && c.innerVoice.length > 0) {
          copPrompt += '\n\nINNER VOICE:';
          for (const line of c.innerVoice) copPrompt += `\n  "${line}"`;
        }
        if (c.earIntel && Array.isArray(c.earIntel) && c.earIntel.length > 0) {
          copPrompt += '\n\nINTELLIGENCE:';
          for (const intel of c.earIntel) copPrompt += `\n  ${intel}`;
        }
        if (copWorldLines.length > 0) {
          copPrompt += '\n\nSITUATION:';
          for (const line of copWorldLines) copPrompt += `\n${line}`;
        }
        // Strategic notebook — past observations and thinking
        if (c.notebookBlock && typeof c.notebookBlock === 'string') {
          copPrompt += '\n\n' + c.notebookBlock;
        }

        // Strategic nudges — game-state-driven motivational hints
        const copNudges = buildAgentStrategicNudges('cop', c, c.agentTraits);
        if (copNudges.length > 0) {
          copPrompt += '\n\nWHAT YOU SHOULD BE THINKING ABOUT:';
          for (const nudge of copNudges.slice(0, 3)) {
            copPrompt += `\n- ${nudge}`;
          }
        }

        request.systemPromptOverride = copPrompt;
      } else if (c.agentType && c.agentType !== 'cop') {
        // Wire ALL non-cop agent type system prompts (previously dead code)
        const agentType = c.agentType as AgentType;
        const config = AGENT_TYPES[agentType];
        if (config) {
          let template = config.system_prompt_template;

          // Supplier tier-specific templates
          if (agentType === 'supplier' && c.sourceLevel) {
            const level = Number(c.sourceLevel);
            if (level >= 3 && config.system_prompt_template_l3) template = config.system_prompt_template_l3;
            else if (level >= 2 && config.system_prompt_template_l2) template = config.system_prompt_template_l2;
            else if (config.system_prompt_template_l1) template = config.system_prompt_template_l1;
          }

          // Inject all template variables from systemPromptVars
          const vars = request.systemPromptVars ?? {};
          let prompt = template;
          for (const [key, value] of Object.entries(vars)) {
            prompt = prompt.replace(new RegExp(`\\{${key}\\}`, 'g'), String(value));
          }

          // Add inner voice if present
          if (c.innerVoice && Array.isArray(c.innerVoice) && c.innerVoice.length > 0) {
            prompt += '\n\nINNER VOICE:';
            for (const line of c.innerVoice) {
              prompt += `\n  "${line}"`;
            }
          }

          // Add ear intel if present
          if (c.earIntel && Array.isArray(c.earIntel) && c.earIntel.length > 0) {
            prompt += '\n\nSTREET INTEL:';
            for (const intel of c.earIntel) {
              prompt += `\n  ${intel}`;
            }
          }

          // Add world context — market, cops, rivals, events, target info
          const worldLines: string[] = [];

          // Economic awareness
          if (c.ownCash != null) worldLines.push(`Your cash: $${c.ownCash}`);
          if (c.ownHeat != null && c.ownHeat > 0) worldLines.push(`Your heat: ${c.ownHeat}/100`);
          if (c.drugFocus) worldLines.push(`Your primary drug: ${c.drugFocus}`);

          // Market conditions
          if (c.marketConditions && Array.isArray(c.marketConditions)) {
            const marketLines = c.marketConditions.map((m: any) => {
              const sat = m.saturation ?? 0.5;
              const label = sat > 0.8 ? 'flooded' : sat > 0.5 ? 'saturated' : sat > 0.3 ? 'balanced' : 'high demand';
              return `${m.drug_type}: ${label} (${(sat * 100).toFixed(0)}% saturation)`;
            });
            worldLines.push(`Local market in ${c.agentCity}: ${marketLines.join(', ')}`);
          }

          // Police and rival presence
          if (c.copCountInCity > 0) {
            const copLevel = c.copCountInCity > 15 ? 'heavy police presence' : c.copCountInCity > 8 ? 'moderate police presence' : 'light police presence';
            worldLines.push(`Police in ${c.agentCity}: ${c.copCountInCity} cops (${copLevel})`);
          }
          if (c.rivalCountInCity > 0) {
            worldLines.push(`Rival activity: ${c.rivalActivityLevel} (${c.rivalCountInCity} crime bosses in city)`);
          }

          // City events
          if (c.activeCityEvents && Array.isArray(c.activeCityEvents)) {
            for (const evt of c.activeCityEvents) {
              worldLines.push(`City event: "${evt.title}" (${evt.event_type}${evt.affected_drugs ? `, affects ${evt.affected_drugs}` : ''})`);
            }
          }

          // Target player info
          if (c.targetName && c.targetName !== 'unknown') {
            worldLines.push(`Your target/client: ${c.targetName} in ${c.targetCity ?? '?'}, heat ${c.targetHeat ?? '?'}, status: ${c.targetStatus ?? '?'}, reputation: ${c.targetRep ?? 0}`);
          }

          // Recent conversation
          if (c.recentMessages && Array.isArray(c.recentMessages) && c.recentMessages.length > 0) {
            worldLines.push('Recent conversation:');
            for (const msg of c.recentMessages.slice(0, 10)) {
              worldLines.push(`  ${msg}`);
            }
          }

          if (worldLines.length > 0) {
            prompt += '\n\nWORLD CONTEXT:';
            for (const line of worldLines) {
              prompt += `\n${line}`;
            }
          }

          // Strategic notebook — past observations and thinking
          if (c.notebookBlock && typeof c.notebookBlock === 'string') {
            prompt += '\n\n' + c.notebookBlock;
          }

          // Strategic nudges — game-state-driven motivational hints
          const agentNudges = buildAgentStrategicNudges(agentType, c, c.agentTraits);
          if (agentNudges.length > 0) {
            prompt += '\n\nWHAT YOU SHOULD BE THINKING ABOUT:';
            for (const nudge of agentNudges.slice(0, 3)) {
              prompt += `\n- ${nudge}`;
            }
          }

          request.systemPromptOverride = prompt;
        }
      }
    }
    return undefined;
  }

  afterDecision(characterId: string, result: AgentDecisionResult): void {
    // Could log to inference_log here
  }

  // Tick hooks
  async onSlowTick(timestamp: number): Promise<void> {
    await handleSlowTick(timestamp);
  }
  onFastTick(timestamp: number): void {}
}

// ── Helpers ───────────────────────────────────────────────

function buildVisiblePlayerInfo(player: Player, sees: string[]): Record<string, unknown> {
  const info: Record<string, unknown> = {};

  for (const field of sees) {
    switch (field) {
      case 'heat':
        info.targetHeat = player.heat;
        break;
      case 'visible_status':
        info.visibleStatus = getVisibilityStatus(player.heat);
        break;
      case 'assets':
        info.hasAssets = true;
        break;
      case 'crew_count':
        info.crewCountVisible = true;
        break;
      case 'territory':
        info.territoryVisible = true;
        break;
      case 'transaction_patterns':
        info.transactionPatternsVisible = true;
        break;
      case 'exact_cash':
        info.targetCashDirty = player.cash_dirty;
        info.targetCashClean = player.cash_clean;
        break;
      case 'legal_status':
        info.legalStatus = player.status;
        info.activeCaseId = player.active_case_id;
        break;
      case 'case_strength':
        info.caseStrengthVisible = true;
        break;
      case 'reliability':
        info.reliabilityVisible = true;
        break;
      case 'connection_tier':
        info.connectionTierVisible = true;
        break;
      case 'recent_events':
      case 'recent_events_surface':
        info.recentEventsVisible = true;
        break;
      case 'crew_names':
        info.crewNamesVisible = true;
        break;
      case 'transaction_history':
        info.transactionHistoryVisible = true;
        break;
    }
  }

  return info;
}

function getVisibilityStatus(heat: number): string {
  if (heat < 10) return 'calm';
  if (heat < 30) return 'busy';
  if (heat < 60) return 'tense';
  return 'paranoid';
}

function formatMemoriesBlock(custom: Record<string, unknown>): string {
  const parts: string[] = [];

  const traumatic = custom.traumaticMemories as string[] | undefined;
  if (traumatic && traumatic.length > 0) {
    parts.push('DEEP MEMORIES (never forgotten):');
    for (const m of traumatic) parts.push(`- ${m}`);
  }

  const recent = custom.recentMemories as string[] | undefined;
  if (recent && recent.length > 0) {
    parts.push('RECENT MEMORIES:');
    for (const m of recent) parts.push(`- ${m}`);
  }

  // Connection history — grouped by connection type
  const connMems = custom.connectionMemories as Record<string, string[]> | undefined;
  if (connMems && Object.keys(connMems).length > 0) {
    parts.push('CONNECTION HISTORY:');
    for (const [connType, memories] of Object.entries(connMems)) {
      parts.push(`  [${connType.toUpperCase()}]`);
      for (const m of memories) parts.push(`  - ${m}`);
    }
  }

  const messages = custom.messageHistory as string[] | undefined;
  if (messages && messages.length > 0) {
    parts.push('RECENT CONVERSATION:');
    for (const m of messages) parts.push(`  ${m}`);
  }

  const threats = custom.pendingThreats as string[] | undefined;
  if (threats && threats.length > 0) {
    parts.push('ACTIVE THREATS:');
    for (const t of threats) parts.push(`- ${t}`);
  }

  if (parts.length === 0) return 'No significant memories yet.';
  return parts.join('\n');
}
