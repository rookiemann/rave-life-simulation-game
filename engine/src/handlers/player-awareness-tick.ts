/**
 * Player Awareness Tick — surfaces hidden game state to players.
 *
 * Phase A: Make existing systems visible (low effort, high impact).
 *
 * Six systems surfaced:
 *   1. Investigation awareness — hints that cops are building a case
 *   2. Crew loyalty warnings — flag at-risk crew before they flip
 *   3. Supply disruption notifications — "word on the street" when sources go hot
 *   4. Territory/market share briefings — show market conditions
 *   5. Skill progression feedback — notify on level-ups
 *   6. Intel push notifications — push new intel via WebSocket
 *
 * Called from lifecycle-tick.ts every 10 ticks (~5 min game time).
 * Uses phone messages (in-game SMS) for narrative warnings and
 * WebSocket pushToPlayer for real-time UI notifications.
 */

import * as Q from '../db/queries.js';
import { query as rawQuery } from '../db/sqlite.js';
import { pushToPlayer } from '../stubs/ws-stubs.js';
import { getAgentState, type CopState } from '../db/agent-state.js';
import { COPS, HEAT } from '../config/law.js';
import { CREW } from '../config/social.js';

// ══════════════════════════════════════════════════════════════
// Track what we've already notified to avoid spam
// ══════════════════════════════════════════════════════════════

// playerId → last notified tier ('noticed' | 'investigated' | 'full_investigation' | 'priority_target')
const investigationNotified = new Map<string, string>();

// playerId → Set<crewMemberId> already warned about
const crewWarningsIssued = new Map<string, Set<string>>();

// playerId → Set<supplierId> already notified as disrupted
const disruptionNotified = new Map<string, Set<string>>();

// playerId → Set<skillName> already notified for level-up at this level
const skillLevelNotified = new Map<string, Set<string>>();

// playerId → last intel count pushed (to detect new intel)
const lastIntelCount = new Map<string, number>();

// Companion guidance — tracks which nudge categories have been sent per player
// Key format: `${playerId}:${nudgeKey}` to prevent re-sending same advice
const companionNudgesSent = new Map<string, number>(); // value = timestamp of last send
const NUDGE_COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes minimum between any nudge to same player
const NUDGE_REPEAT_MS = 4 * 60 * 60 * 1000; // 4 hours before re-sending same nudge type

// ══════════════════════════════════════════════════════════════
// 1. INVESTIGATION AWARENESS
// ══════════════════════════════════════════════════════════════

/**
 * Players get escalating hints that law enforcement is watching.
 * Messages come from their lawyer (if they have one) or as
 * anonymous tips via The Ear.
 *
 * Thresholds (case_strength on any cop targeting them):
 *   10-29: "You've been noticed" — subtle hint
 *   30-59: "They're building a case" — clear warning
 *   60-79: "Full investigation" — urgent
 *   80+:   "Arrest imminent" — critical
 */
async function processInvestigationAwareness(): Promise<void> {
  const players = await Q.getAlivePlayers();
  const allAgents = await Q.getAllActiveAgents();
  const cops = allAgents.filter(a => a.agent_type === 'cop');

  for (const player of players) {
    if (player.status !== 'active') continue;

    // Find the strongest case against this player
    let maxCaseStrength = 0;
    let investigatingCop: any = null;

    for (const cop of cops) {
      const state = getAgentState<CopState>(cop);
      if (state.active_case_target !== player.id) continue;
      if ((state.case_strength ?? 0) > maxCaseStrength) {
        maxCaseStrength = state.case_strength ?? 0;
        investigatingCop = cop;
      }
    }

    if (maxCaseStrength < 10) {
      investigationNotified.delete(player.id);
      continue;
    }

    // Determine tier
    let tier: string;
    let message: string;
    let wsType: string;

    if (maxCaseStrength >= 80) {
      tier = 'priority_target';
      message = pickRandom([
        'Word is the feds got a file on you thick as a bible. Get a lawyer NOW or start running.',
        'Somebody called in a tip. They got warrants being drawn up. This is serious.',
        'Every cop in the city knows your name. You need to lay low or disappear.',
      ]);
      wsType = 'warning.arrest_imminent';
    } else if (maxCaseStrength >= 60) {
      tier = 'full_investigation';
      message = pickRandom([
        'There\'s a detective asking questions about you. Not beat cops — detectives. Watch yourself.',
        'Heard through the grapevine — somebody\'s running surveillance on your spots.',
        'Your name came up at the precinct. They got photos, records. Be careful.',
      ]);
      wsType = 'warning.full_investigation';
    } else if (maxCaseStrength >= 30) {
      tier = 'investigated';
      message = pickRandom([
        'Saw an unmarked car sitting on your block two days in a row. Could be nothing.',
        'Some cop was asking around about you at the diner. Might want to cool it.',
        'Heads up — heard your name mentioned by somebody who knows somebody at the precinct.',
      ]);
      wsType = 'warning.case_building';
    } else {
      tier = 'noticed';
      message = pickRandom([
        'Beat cop was eyeballing you today. Probably nothing, but stay sharp.',
        'Somebody said a patrol car slowed down near your spot. Just a heads up.',
        'Watch the heat — you\'re starting to get looks from uniforms.',
      ]);
      wsType = 'warning.noticed';
    }

    // Only notify if this is a NEW or ESCALATED tier
    const lastTier = investigationNotified.get(player.id);
    const tierOrder = ['noticed', 'investigated', 'full_investigation', 'priority_target'];
    if (lastTier && tierOrder.indexOf(tier) <= tierOrder.indexOf(lastTier)) continue;

    investigationNotified.set(player.id, tier);

    // Find player's lawyer to send the message, or use anonymous source
    const playerAgents = await Q.getAgentsByPlayer(player.id);
    const lawyer = playerAgents.find(a => a.agent_type === 'lawyer');

    if (lawyer) {
      await Q.sendMessage(lawyer.id, 'agent', player.id, 'player', message);
    } else {
      // Send as phone notification from "Unknown Number"
      await Q.createIntel({
        player_id: player.id,
        intel_category: 'cop_activity',
        intel_type: 'investigation_warning',
        city: player.city ?? '',
        title: tier === 'priority_target' ? 'ARREST IMMINENT' :
               tier === 'full_investigation' ? 'Under Investigation' :
               tier === 'investigated' ? 'Cops Asking Questions' : 'Eyes On You',
        detail: message,
        data: JSON.stringify({ tier, source: 'network_tip' }),
        source_ring: 'network',
        accuracy: 0.85,
        modifier_value: 0,
        expires_at: new Date(Date.now() + 3600_000), // 1 hour
      });
    }

    pushToPlayer(player.id, {
      type: wsType,
      data: {
        tier,
        case_strength_hint: maxCaseStrength >= 80 ? 'critical' :
                            maxCaseStrength >= 60 ? 'high' :
                            maxCaseStrength >= 30 ? 'moderate' : 'low',
        cop_department: investigatingCop ? getAgentState<CopState>(investigatingCop).department : 'municipal',
        message,
      },
    });
  }
}

// ══════════════════════════════════════════════════════════════
// 2. CREW LOYALTY WARNINGS
// ══════════════════════════════════════════════════════════════

/**
 * Warn players when crew members are approaching flip threshold.
 * Three warning levels:
 *   loyalty < 50: "seems distracted" — early signal
 *   loyalty < 35: "talking to people" — getting dangerous
 *   loyalty < flip_threshold+5: "about to turn" — critical
 */
async function processCrewLoyaltyWarnings(): Promise<void> {
  const allCrew = await Q.getAllActiveCrew();

  for (const cm of allCrew) {
    // Skip already-warned crew at this level
    const warned = crewWarningsIssued.get(cm.player_id) ?? new Set();

    const agent = await Q.getAgent(cm.agent_id);
    if (!agent) continue;

    const crewName = agent.name ?? cm.role;
    let warningLevel: string | null = null;
    let message = '';

    if (cm.loyalty < CREW.flip_loyalty_threshold + 5 && cm.loyalty >= CREW.flip_loyalty_threshold) {
      warningLevel = `${cm.id}:critical`;
      message = pickRandom([
        `${crewName} ain't answering calls. Last time somebody went quiet like that, they showed up wearing a wire.`,
        `Yo, ${crewName} was seen talking to someone in a suit downtown. That ain't a lawyer.`,
        `${crewName} is shaky. Real shaky. You might want to cut them loose before they cut you.`,
      ]);
    } else if (cm.loyalty < 35) {
      warningLevel = `${cm.id}:danger`;
      message = pickRandom([
        `${crewName} been running their mouth. People are talking.`,
        `${crewName} seems off lately. Showing up late, acting nervous. Keep an eye on them.`,
        `Word is ${crewName} been asking around about witness protection. Just a rumor.`,
      ]);
    } else if (cm.loyalty < 50) {
      warningLevel = `${cm.id}:caution`;
      message = pickRandom([
        `${crewName} seems distracted lately. Might be nothing.`,
        `${crewName} didn't show up on time yesterday. First time in a while.`,
        `${crewName} asked about getting paid more. Might want to throw them a bone.`,
      ]);
    }

    if (!warningLevel || warned.has(warningLevel)) continue;

    warned.add(warningLevel);
    crewWarningsIssued.set(cm.player_id, warned);

    // Send via companion if available, otherwise direct
    const companion = (await Q.getAgentsByPlayer(cm.player_id))
      .find(a => a.agent_type === 'companion');

    if (companion) {
      await Q.sendMessage(companion.id, 'agent', cm.player_id, 'player', message);
    }

    pushToPlayer(cm.player_id, {
      type: 'warning.crew_loyalty',
      data: {
        crew_id: cm.id,
        crew_name: crewName,
        role: cm.role,
        loyalty_hint: cm.loyalty < CREW.flip_loyalty_threshold + 5 ? 'critical' :
                      cm.loyalty < 35 ? 'danger' : 'caution',
        message,
      },
    });
  }
}

// ══════════════════════════════════════════════════════════════
// 3. SUPPLY DISRUPTION NOTIFICATIONS
// ══════════════════════════════════════════════════════════════

/**
 * When production suppliers get busted/investigated/flagged,
 * notify affected players through their connection network.
 */
async function processSupplyDisruptionNotifications(): Promise<void> {
  const allAgents = await Q.getAllActiveAgents();
  const supplierTypes = ['chemical_supplier', 'corrupt_vet', 'corrupt_doctor'];
  const suppliers = allAgents.filter(a => supplierTypes.includes(a.agent_type));

  for (const supplier of suppliers) {
    const state = supplier.agent_state ? JSON.parse(supplier.agent_state) : {};
    const isDisrupted = state.currently_busted || state.under_investigation || state.flagged;
    if (!isDisrupted) continue;

    // Find all players connected to this supplier
    const players = await Q.getAlivePlayers();
    for (const player of players) {
      if (player.city !== supplier.city) continue;

      const notified = disruptionNotified.get(player.id) ?? new Set();
      if (notified.has(supplier.id)) continue;

      notified.add(supplier.id);
      disruptionNotified.set(player.id, notified);

      const supplierLabel = supplier.agent_type === 'chemical_supplier' ? 'chemical connect' :
                           supplier.agent_type === 'corrupt_vet' ? 'vet contact' : 'doctor';

      const message = pickRandom([
        `Your ${supplierLabel} in ${supplier.city} is hot right now. Don't call them for a while.`,
        `Word is your ${supplierLabel} got raided. Supply is gonna be tight for a bit.`,
        `The ${supplierLabel} you use? They're under heat. Prices going up, supply going down.`,
      ]);

      await Q.createIntel({
        player_id: player.id,
        intel_category: 'drug_market',
        intel_type: 'supply_disrupted',
        city: supplier.city ?? '',
        title: `Supply disruption — ${supplier.city}`,
        detail: message,
        data: JSON.stringify({ supplier_type: supplier.agent_type, supplier_id: supplier.id }),
        source_ring: 'network',
        accuracy: 0.90,
        modifier_value: 50, // +50% price spike
        expires_at: new Date(Date.now() + 7200_000), // 2 hours
      });

      pushToPlayer(player.id, {
        type: 'alert.supply_disruption',
        data: {
          supplier_type: supplier.agent_type,
          city: supplier.city,
          message,
        },
      });
    }
  }

  // Clean up restored suppliers from notification tracking
  for (const supplier of suppliers) {
    const state = supplier.agent_state ? JSON.parse(supplier.agent_state) : {};
    const isDisrupted = state.currently_busted || state.under_investigation || state.flagged;
    if (!isDisrupted) {
      // Remove from all player notification sets
      for (const [, notified] of disruptionNotified) {
        notified.delete(supplier.id);
      }
    }
  }
}

// ══════════════════════════════════════════════════════════════
// 4. TERRITORY / MARKET BRIEFING
// ══════════════════════════════════════════════════════════════

/**
 * Push market conditions to players. Shows:
 *   - Saturation level per drug in their city (buyer's/seller's market)
 *   - Price trend direction
 *   - Competing dealer activity level
 *
 * Only pushes when conditions change significantly.
 */
const lastMarketPush = new Map<string, Record<string, number>>(); // playerId → { "city:drug": saturation }

async function processMarketBriefing(): Promise<void> {
  const players = await Q.getAlivePlayers();

  for (const player of players) {
    if (player.status !== 'active' || !player.city) continue;

    // Get market state for player's city
    let markets: any[];
    try {
      markets = await rawQuery<any>(
        'SELECT * FROM city_market_state WHERE city = ?',
        [player.city]
      );
    } catch { continue; }

    if (!markets || markets.length === 0) continue;

    const briefing: Array<{
      drug: string;
      saturation: string;
      price_trend: string;
      opportunity: boolean;
    }> = [];

    const lastPush = lastMarketPush.get(player.id) ?? {};
    let changed = false;

    for (const market of markets) {
      const key = `${market.city}:${market.drug_type}`;
      const lastSat = lastPush[key] ?? 1.0;
      const currentSat = market.saturation ?? 1.0;

      // Only report significant changes (>15% shift)
      if (Math.abs(currentSat - lastSat) > 0.15) {
        changed = true;
      }

      lastPush[key] = currentSat;

      let satLabel: string;
      let trend: string;
      let opportunity = false;

      if (currentSat < 0.5) {
        satLabel = 'scarce';
        trend = 'prices high';
        opportunity = true;
      } else if (currentSat < 0.8) {
        satLabel = 'tight';
        trend = 'prices above average';
      } else if (currentSat <= 1.2) {
        satLabel = 'balanced';
        trend = 'prices normal';
      } else if (currentSat <= 1.5) {
        satLabel = 'oversupplied';
        trend = 'prices dropping';
      } else {
        satLabel = 'flooded';
        trend = 'prices crashed';
        opportunity = false;
      }

      briefing.push({
        drug: market.drug_type,
        saturation: satLabel,
        price_trend: trend,
        opportunity,
      });
    }

    lastMarketPush.set(player.id, lastPush);

    if (!changed) continue;

    // Build narrative briefing
    const opportunities = briefing.filter(b => b.opportunity);
    const floods = briefing.filter(b => b.saturation === 'flooded');

    if (opportunities.length > 0 || floods.length > 0) {
      const parts: string[] = [];
      for (const opp of opportunities) {
        parts.push(`${opp.drug} is scarce — sellers get premium prices`);
      }
      for (const flood of floods) {
        parts.push(`${flood.drug} is flooded — don't sell right now`);
      }

      pushToPlayer(player.id, {
        type: 'intel.market_briefing',
        data: {
          city: player.city,
          briefing,
          summary: parts.join('. ') + '.',
        },
      });
    }
  }
}

// ══════════════════════════════════════════════════════════════
// 5. SKILL PROGRESSION FEEDBACK
// ══════════════════════════════════════════════════════════════

/**
 * Check for skill level-ups and notify the player.
 * Runs by checking current levels against last-known levels.
 */
async function processSkillProgressionFeedback(): Promise<void> {
  const players = await Q.getAlivePlayers();

  for (const player of players) {
    if (player.status !== 'active') continue;

    let skills: any[];
    try {
      skills = await Q.getPlayerSkills(player.id);
    } catch { continue; }

    const notified = skillLevelNotified.get(player.id) ?? new Set();
    let anyNew = false;

    for (const skill of skills) {
      const level = skill.level ?? 0;
      if (level < 5) continue; // Don't spam for tiny levels

      // Notify at milestones: 5, 10, 15, 20, 25, 30, 40, 50, 75, 100
      const milestones = [5, 10, 15, 20, 25, 30, 40, 50, 75, 100];
      const currentMilestone = milestones.filter(m => level >= m).pop();
      if (!currentMilestone) continue;

      const key = `${skill.skill_name}:${currentMilestone}`;
      if (notified.has(key)) continue;

      notified.add(key);
      anyNew = true;

      const skillLabels: Record<string, string> = {
        negotiation: 'Negotiation',
        evasion: 'Evasion',
        distribution: 'Distribution',
        chemistry: 'Chemistry',
        cooking: 'Cooking',
        charm: 'Charm',
        streetwise: 'Street Smarts',
        intimidation: 'Intimidation',
      };

      const unlocks: Record<string, Record<number, string>> = {
        chemistry: { 10: 'You can now cook GHB.' },
        cooking: { 25: 'You can now process ketamine.' },
        charm: { 5: 'You can now run benzo scripts.' },
      };

      const unlock = unlocks[skill.skill_name]?.[currentMilestone];

      pushToPlayer(player.id, {
        type: 'progression.skill_up',
        data: {
          skill: skill.skill_name,
          label: skillLabels[skill.skill_name] ?? skill.skill_name,
          level: currentMilestone,
          unlock: unlock ?? null,
        },
      });
    }

    if (anyNew) {
      skillLevelNotified.set(player.id, notified);
    }
  }
}

// ══════════════════════════════════════════════════════════════
// 6. INTEL PUSH NOTIFICATIONS
// ══════════════════════════════════════════════════════════════

/**
 * Push new intel discoveries to players via WebSocket.
 * Checks for unread intel and sends real-time notification.
 */
async function processIntelPushNotifications(): Promise<void> {
  const players = await Q.getAlivePlayers();

  for (const player of players) {
    if (player.status !== 'active') continue;

    let intelItems: any[];
    try {
      intelItems = await Q.getActiveIntel(player.id);
    } catch { continue; }

    const unread = intelItems.filter((i: any) => !i.is_read);
    const lastCount = lastIntelCount.get(player.id) ?? 0;

    if (unread.length > lastCount) {
      // New intel arrived — push the latest ones
      const newItems = unread.slice(0, unread.length - lastCount);

      for (const item of newItems) {
        pushToPlayer(player.id, {
          type: 'intel.new_discovery',
          data: {
            id: item.id,
            category: item.intel_category,
            type: item.intel_type,
            city: item.city,
            title: item.title,
            detail: item.detail,
            accuracy: item.accuracy,
            source_ring: item.source_ring,
          },
        });
      }
    }

    lastIntelCount.set(player.id, unread.length);
  }
}

// ══════════════════════════════════════════════════════════════
// 7. COMPANION PROGRESSION GUIDANCE
// ══════════════════════════════════════════════════════════════

/**
 * Companion sends organic, contextual SMS messages guiding the player.
 * Messages come from the companion character — a street-smart partner
 * giving real advice, not system notifications.
 *
 * Checks nudge categories in priority order, sends AT MOST ONE per
 * player per call. Rate-limited: 30 min cooldown per player,
 * 4 hour repeat cooldown per nudge type.
 */
async function processCompanionGuidance(): Promise<void> {
  const players = await Q.getAlivePlayers();

  for (const player of players) {
    if (player.status !== 'active') continue;

    // Get companion — must exist to send guidance
    const companion = await Q.getCompanionPlayer(player.id);
    if (!companion) continue;

    const senderId = companion.id;
    const companionName = companion.street_name ?? 'Your companion';

    // Rate limit: max 1 nudge per 30 min per player
    const lastNudgeTime = companionNudgesSent.get(`${player.id}:_any`) ?? 0;
    if (Date.now() - lastNudgeTime < NUDGE_COOLDOWN_MS) continue;

    // Gather player state
    const crew = await Q.getCrew(player.id);
    const assets = await Q.getPlayerAssets(player.id);
    const hasVenue = assets.some((a: any) =>
      a.asset_category === 'venue' ||
      a.asset_subtype?.includes('bar') ||
      a.asset_subtype?.includes('club') ||
      a.asset_subtype?.includes('venue')
    );
    const inventory = await Q.getInventory(player.id);
    const totalInventory = inventory.reduce((s, i) => s + i.quantity, 0);
    const connections = await Q.getConnections(player.id);
    const delegations = await Q.getDelegations(player.id);

    let nudgeKey = '';
    let message = '';

    // ── EARLY GAME NUDGES (fire first for new players) ──────

    // Companion is hungry — most urgent early signal
    if (!nudgeKey) {
      const compHunger = companion.hunger ?? 0;
      if (compHunger >= 30) {
        nudgeKey = 'companion_hungry';
        if (compHunger >= 70) {
          message = pickRandom([
            "Boss I haven't eaten in days. I'm getting weak out here.",
            "I need food bad. Can't think straight when I'm this hungry.",
          ]);
        } else {
          message = pickRandom([
            "I'm hungry boss. Could use a meal.",
            "My stomach's been growling all day. Can you feed me?",
            "I could really use something to eat.",
          ]);
        }
      }
    }

    // Companion is homeless and wants a shower/place to stay
    if (!nudgeKey) {
      const compAiState = await Q.getPlayerAiState(companion.id);
      if ((companion.lifestyle_tier === 'homeless' || companion.housing_source === 'homeless') && compAiState?.housing_source !== 'with_boss') {
        nudgeKey = 'companion_needs_shelter';
        message = pickRandom([
          "I could really use a shower boss. Living on the street is rough.",
          "I slept behind a dumpster last night. You got room for me?",
          "I need a place to crash. Can't keep doing this.",
          "I stink boss. I need a roof over my head. Even your couch would do.",
        ]);
      }
    }

    // Companion offers advice when player seems idle/new (low rep, few actions)
    if (!nudgeKey) {
      if (player.street_reputation < 5) {
        nudgeKey = 'companion_advice_intro';
        message = pickRandom([
          "You want my advice? Keep your ear to the ground. The Ear picks up intel on who's doing what. That's how we find opportunities.",
          "Here's how this works — we need connections to buy, spots to sell, and a plan to not get caught. What you wanna do first?",
          "We should figure out our next move. I can help you buy product, find spots, or scout for connections. What's the play?",
          "First thing — we need product. You got a connect lined up? If not, I know somebody. Say the word.",
        ]);
      }
    }

    // Companion needs rent money (has own place but broke)
    if (!nudgeKey) {
      const compAiState = await Q.getPlayerAiState(companion.id);
      if (compAiState?.housing_source === 'own' && companion.lifestyle_tier !== 'homeless') {
        const companionCash = (companion.cash_dirty ?? 0) + (companion.cash_clean ?? 0);
        // Check if companion can't afford next rent (rough estimate)
        if (companionCash < 200 && (player.cash_dirty + player.cash_clean) > 1000) {
          nudgeKey = 'companion_needs_rent';
          message = pickRandom([
            "Boss, rent's coming up and I'm short. Could you spot me?",
            "I need money for rent or I'm back on the street. Can you help?",
            "Landlord's been on my case. I need cash for rent, boss.",
          ]);
        }
      }
    }

    // ── 1. no_crew_high_rep ────────────────────────────────
    if (
      !nudgeKey &&
      player.street_reputation >= 20 &&
      crew.length === 0 &&
      (player.cash_dirty + player.cash_clean) >= 1000
    ) {
      nudgeKey = 'no_crew_high_rep';
      message = pickRandom([
        "Yo, you're moving weight solo? That's how people get caught. Want me to put the word out? I know some runners looking for work.",
        "You need people. A lookout at minimum — someone to watch your back while you work. Say the word and I'll find someone.",
        "Listen, I can scout talent for you. Runners, muscle, lookouts — I know who's available. You just gotta hire them.",
      ]);
    }

    // ── 2. no_venue_rich ───────────────────────────────────
    if (
      !nudgeKey &&
      player.cash_dirty >= 15000 &&
      !hasVenue &&
      player.street_reputation >= 15
    ) {
      const cashK = Math.floor(player.cash_dirty / 1000);
      nudgeKey = 'no_venue_rich';
      message = pickRandom([
        `You're sitting on $${cashK}k dirty and nowhere to wash it. You need a front — a bar, a club, something. That dirty cash is a target.`,
        "All that paper and no way to clean it? Get a venue. I know a few spots looking for new ownership. Bars are cheap to start.",
        "Real talk — without a venue, that cash is just evidence. A bar or club launders it automatically every week.",
      ]);
    }

    // ── 3. idle_crew ───────────────────────────────────────
    if (!nudgeKey && crew.length > 0 && delegations.length === 0) {
      // Get a crew member name for the message
      let crewLabel = `${crew.length} people`;
      if (crew.length === 1) {
        const crewAgent = await Q.getAgent(crew[0].agent_id);
        crewLabel = crewAgent?.name ?? crew[0].role;
      }
      nudgeKey = 'idle_crew';
      if (crew.length === 1) {
        message = pickRandom([
          `Your crew is just standing around. Put ${crewLabel} on sells — they can move product while you handle business.`,
          `Why you paying people to do nothing? Delegate them — sell, lookout, protect. They're costing you.`,
        ]);
      } else {
        message = pickRandom([
          `Your crew is just standing around. Put them on sells — they can move product while you handle business.`,
          `Why you paying ${crew.length} people to do nothing? Delegate them — sell, lookout, protect. They're costing you.`,
        ]);
      }
    }

    // ── 4. heat_rising_no_action ───────────────────────────
    if (!nudgeKey && player.heat >= 40) {
      // Check if player has a lawyer
      const playerAgents = await Q.getAgentsByPlayer(player.id);
      const hasLawyer = playerAgents.some(a => a.agent_type === 'lawyer');
      // Not traveling (status is active, not traveling)
      if (!hasLawyer) {
        nudgeKey = 'heat_rising_no_action';
        message = pickRandom([
          `Heat's at ${player.heat}. You need to move or get a lawyer. I can deliver product to other cities if you need to lay low.`,
          "Cops are getting close. Either travel to cool off or hire a lawyer to slow them down. I'll hold things down here.",
        ]);
      }
    }

    // ── 5. no_connections_stuck ────────────────────────────
    if (
      !nudgeKey &&
      connections.length <= 2 &&
      player.street_reputation >= 10
    ) {
      nudgeKey = 'no_connections_stuck';
      message = pickRandom([
        "You need more connects. Explore the city — hit different spots, talk to people. Or I can scout around.",
        "Your network is thin. More connections = better prices, more intel. Get out there and explore.",
      ]);
    }

    // ── 6. big_inventory_no_ship ──────────────────────────
    if (!nudgeKey && totalInventory > 100) {
      // Check if player has ever shipped
      try {
        const shipHistory = await rawQuery<any>(
          'SELECT COUNT(*) as cnt FROM shipping WHERE player_id = ?',
          [player.id]
        );
        const hasShipped = (shipHistory[0]?.cnt ?? 0) > 0;

        if (!hasShipped && player.city) {
          // Pick a different city to suggest
          const { CITIES } = await import('../config/cities.js');
          const otherCities = CITIES.filter((c: any) => c !== player.city);
          const bestCity = pickRandom([...otherCities]);

          nudgeKey = 'big_inventory_no_ship';
          message = pickRandom([
            `You're holding ${totalInventory} units. Ship some to ${bestCity} — prices are better there and it spreads your risk.`,
            "That's a lot of product to have on you. Ship some out — USPS is cheap, FedEx is fast. Spread it around.",
          ]);
        }
      } catch {
        // Skip this nudge if query fails
      }
    }

    // ── 7. idle_with_options — player sitting on cash with connections ─────
    if (!nudgeKey && (player.cash_dirty + player.cash_clean) > 1000 && connections.length > 0) {
      // Check for recent activity — skip if player acted recently
      try {
        const { query: rawQuery } = await import('../db/mysql.js');
        const recentActions = await rawQuery<any>(
          `SELECT COUNT(*) as cnt FROM event_queue WHERE player_id = ? AND created_at > datetime('now', '-1 hours')`,
          [player.id]
        );
        if ((recentActions[0]?.cnt ?? 0) === 0) {
          // Get companion intel for real data
          const intel = await Q.getActiveIntel(companion.id);
          const marketIntel = intel?.find((i: any) => i.intel_category === 'drug_market');
          if (marketIntel) {
            nudgeKey = 'idle_with_options';
            message = `Yo I heard ${marketIntel.title?.slice(0, 60) ?? 'something good'}. You sitting on cash, lets move.`;
          } else {
            nudgeKey = 'idle_with_options';
            message = pickRandom([
              "You got cash and connects. What we waiting for?",
              "Money ain't making money sitting there. Let's re-up.",
            ]);
          }
        }
      } catch { /* skip this nudge */ }
    }

    // ── 8. price_opportunity — real market intel from companion ─────
    if (!nudgeKey) {
      try {
        const intel = await Q.getActiveIntel(companion.id);
        const marketIntel = intel?.filter((i: any) => i.intel_category === 'drug_market');
        if (marketIntel && marketIntel.length > 0) {
          const best = marketIntel[0];
          const data = typeof best.data === 'string' ? JSON.parse(best.data) : best.data;
          if (data?.direction === 'down') {
            nudgeKey = 'price_opportunity';
            message = `${data.drug_type ?? 'Product'} cheap right now in ${best.city ?? 'the city'}. Good time to buy.`;
          } else if (data?.direction === 'up') {
            nudgeKey = 'price_opportunity';
            message = `${data.drug_type ?? 'Product'} prices up in ${best.city ?? 'the city'}. Sell now.`;
          }
        }
      } catch { /* skip */ }
    }

    // ── 9. danger_warning — cop activity intel ─────
    if (!nudgeKey) {
      try {
        const intel = await Q.getActiveIntel(companion.id);
        const copIntel = intel?.find((i: any) => i.intel_category === 'cop_activity');
        if (copIntel) {
          nudgeKey = 'danger_warning';
          message = pickRandom([
            "Feds asking around. Lay low for a bit.",
            "Heard cops been watching the spots. Be careful.",
            "Word is they running a sting. Watch yourself.",
          ]);
        }
      } catch { /* skip */ }
    }

    // ── 10. connection_opportunity — people movement intel ─────
    if (!nudgeKey) {
      try {
        const intel = await Q.getActiveIntel(companion.id);
        const moveIntel = intel?.find((i: any) => i.intel_category === 'people_movement');
        if (moveIntel) {
          nudgeKey = 'connection_opportunity';
          message = "New connect might be in town. Want me to check em out?";
        }
      } catch { /* skip */ }
    }

    // ── 10b. companion_housing — homeless companion asks to move in ─────
    if (!nudgeKey) {
      const compAiState = await Q.getPlayerAiState(companion.id);
      if (companion.lifestyle_tier === 'homeless' && compAiState?.housing_source !== 'with_boss') {
        if (player.lifestyle_tier !== 'homeless') {
          nudgeKey = 'companion_housing';
          message = pickRandom([
            `Boss I'm sleeping on the street out here. Can I crash at your place?`,
            `I need a roof over my head. Can I stay at yours?`,
            `Living on the street is rough. You got room for me?`,
            `I could really use a shower boss. Even your couch would do.`,
            `I slept behind a dumpster last night. You got room for me?`,
          ]);
        }
      }
    }

    // ── 11. companion_broke — companion needs cash ─────
    if (!nudgeKey) {
      const companionCash = (companion.cash_dirty ?? 0) + (companion.cash_clean ?? 0);
      if (companionCash < 500 && (player.cash_dirty + player.cash_clean) > 5000) {
        nudgeKey = 'companion_broke';
        message = pickRandom([
          "Boss I'm broke out here. Could use some help.",
          "Running on empty. Need some cash to re-up.",
        ]);
      }
    }

    // ── 12. companion_capabilities_reminder ─────────────────
    if (!nudgeKey) {
      nudgeKey = 'companion_capabilities';
      message = pickRandom([
        "You can direct me to sell, deliver, buy, or explore. I work for you.",
        "Need me to run errands? I can move drugs, scout spots, or sell. Say the word.",
        "I can handle deliveries and sells. Direct me with a task.",
      ]);
    }

    if (message && nudgeKey) {
      // Check repeat cooldown for this specific nudge type
      const lastRepeat = companionNudgesSent.get(`${player.id}:${nudgeKey}`) ?? 0;
      if (Date.now() - lastRepeat < NUDGE_REPEAT_MS) continue;

      // Send as SMS from companion
      try {
        await Q.sendMessage(senderId, 'player', player.id, 'player', message);
        companionNudgesSent.set(`${player.id}:_any`, Date.now());
        companionNudgesSent.set(`${player.id}:${nudgeKey}`, Date.now());

        // WebSocket push
        pushToPlayer(player.id, {
          type: 'companion.guidance',
          data: { nudge: nudgeKey, companion: companionName, message },
        });
      } catch {
        // Silently fail — guidance is non-critical
      }
    }
  }
}

// ══════════════════════════════════════════════════════════════
// MAIN EXPORT
// ══════════════════════════════════════════════════════════════

/**
 * Run all player awareness checks.
 * Called every 10 ticks (~5 min game time) from lifecycle-tick.ts.
 */
export async function processPlayerAwareness(): Promise<void> {
  // Periodic cleanup of notification maps to prevent memory leaks from dead/quit players
  const now = Date.now();
  for (const [key, ts] of companionNudgesSent) {
    if (now - ts > NUDGE_REPEAT_MS * 2) companionNudgesSent.delete(key);
  }
  // Cap notification maps at 500 entries (prune oldest on overflow)
  if (investigationNotified.size > 500) investigationNotified.clear();
  if (crewWarningsIssued.size > 500) crewWarningsIssued.clear();
  if (disruptionNotified.size > 500) disruptionNotified.clear();
  if (skillLevelNotified.size > 500) skillLevelNotified.clear();
  if (lastIntelCount.size > 500) lastIntelCount.clear();

  const start = Date.now();
  await processInvestigationAwareness();
  await processCrewLoyaltyWarnings();
  await processSupplyDisruptionNotifications();
  await processMarketBriefing();
  await processSkillProgressionFeedback();
  await processIntelPushNotifications();
  await processCompanionGuidance();
  const elapsed = Date.now() - start;
  console.log(`[awareness] 8 subsystems processed in ${elapsed}ms`);
}

// ══════════════════════════════════════════════════════════════
// HELPERS
// ══════════════════════════════════════════════════════════════

function pickRandom<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}
