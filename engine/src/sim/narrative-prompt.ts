/**
 * Narrative Roleplaying Proprioception System — World-Class Edition
 *
 * Every prompt is a scene from the character's life. Every number is a feeling.
 * Every relationship has weight. Traits drive the prose so a paranoid cop reads
 * differently than an ambitious one.
 *
 * Token budget: 900-1200 total (system ~100-150, user ~800-1100, response ~60)
 */

import type { Agent } from '../db/models.js';
import type { AgentType } from '../config/agents.js';
import type { PersonaTraits, Ambition, StrategicNotebook } from '../brain/types.js';
import type { CopRank, CopAttitude } from '../db/agent-state.js';
import * as Q from '../db/queries.js';
import { query as rawQuery } from '../db/sqlite.js';
import { chatCompletion } from '../services/llm-client.js';
import { buildMemoryBlock } from '../services/memory-service.js';
import { buildInnerVoice } from '../brain/inner-voice.js';
import { getCurrentTimePeriod, isWeekend as isWeekendNow } from '../engine/time-of-day.js';
import { getProprioceptionLimits } from '../config/providers.js';
import {
  getStrategicNotebook, expireStaleEntries, decayImportance,
} from '../brain/planning-engine.js';
import { NARRATIVE_LLM_TYPES } from '../config/ear.js';
import { recordGameMemory } from '../handlers/memory-bridge.js';
import * as fs from 'fs';

// ════════════════════════════════════════════════════════════
// STATS & LOGGING
// ════════════════════════════════════════════════════════════

const _stats = {
  byType: {} as Record<string, { ok: number; fail: number }>,
  totalOk: 0, totalFail: 0,
  totalDoNothing: 0, totalEchoedIntent: 0,
  totalInputTokens: 0, totalOutputTokens: 0,
  latencySum: 0, callCount: 0,
};

function trackStat(type: string, success: boolean, latencyMs: number): void {
  if (!_stats.byType[type]) _stats.byType[type] = { ok: 0, fail: 0 };
  if (success) { _stats.byType[type].ok++; _stats.totalOk++; }
  else { _stats.byType[type].fail++; _stats.totalFail++; }
  _stats.latencySum += latencyMs;
  _stats.callCount++;
}

export function getNarrativeStats() {
  return {
    byType: { ..._stats.byType }, totalOk: _stats.totalOk, totalFail: _stats.totalFail,
    totalDoNothing: _stats.totalDoNothing, totalEchoedIntent: _stats.totalEchoedIntent,
    totalInputTokens: _stats.totalInputTokens, totalOutputTokens: _stats.totalOutputTokens,
    avgLatencyMs: _stats.callCount > 0 ? Math.round(_stats.latencySum / _stats.callCount) : 0,
    callCount: _stats.callCount,
  };
}

export function resetNarrativeStats(): void {
  _stats.byType = {}; _stats.totalOk = 0; _stats.totalFail = 0;
  _stats.totalDoNothing = 0; _stats.totalEchoedIntent = 0;
  _stats.totalInputTokens = 0; _stats.totalOutputTokens = 0;
  _stats.latencySum = 0; _stats.callCount = 0;
}

function narrativeLog(msg: string): void {
  try { fs.appendFileSync('./sim-output/agent-debug.log', msg + '\n'); } catch {}
}

// ════════════════════════════════════════════════════════════
// TYPES
// ════════════════════════════════════════════════════════════

export interface AgentWorldContext {
  agent: Agent;
  agentType: AgentType;
  agentState: Record<string, any>;
  agentTraits?: PersonaTraits;
  agentAmbitions: Ambition[];
  memoryContext: string;
  realCityHeat: number;
  marketConditions: Array<{ drug_type: string; saturation: number }>;
  copCountInCity: number;
  rivalCountInCity: number;
  activeCityEvents: Array<{ title: string; event_type: string }>;
  recentMessages: string[];
  targetPlayerInfo: Record<string, any>;
  innerVoice: string[];
  earIntel: string[];
  notebookBlock: string;
}

export interface NarrativeAction {
  letter: string;
  label: string;
  toolName: string;
  toolArgs: Record<string, any>;
}

export interface NarrativePromptResult {
  system: string;
  user: string;
  actions: NarrativeAction[];
}

export interface NarrativeDecisionResult {
  toolName: string;
  toolArgs: Record<string, any>;
  intent: string;
}

// ════════════════════════════════════════════════════════════
// DATA GATHERING
// ════════════════════════════════════════════════════════════

export async function gatherAgentContext(agent: Agent): Promise<AgentWorldContext> {
  const agentState = agent.agent_state ? JSON.parse(agent.agent_state) : {};
  const agentType = agent.agent_type as AgentType;
  const agentTraits: PersonaTraits | undefined = agentState?.persona?.traits ?? agentState?.traits;
  const agentAmbitions: Ambition[] = agentState?.persona?.rankedAmbitions ?? agentState?.ambitions ?? [];
  const limits = getProprioceptionLimits();

  let memoryContext = '';
  try {
    memoryContext = await buildMemoryBlock(agent.id, 'agent', `${agentType} in ${agent.city ?? 'unknown'} deciding`, limits.maxMemories);
  } catch {}

  let marketConditions: Array<{ drug_type: string; saturation: number }> = [];
  try {
    if (agent.city) {
      const states = await Q.getCityMarketStates(agent.city);
      marketConditions = states.map(ms => ({
        drug_type: ms.drug_type,
        saturation: (ms as any).saturation ?? (ms.daily_supply && ms.daily_demand ? ms.daily_supply / Math.max(1, ms.daily_demand) : 0.5),
      }));
    }
  } catch {}

  let copCountInCity = 0, rivalCountInCity = 0;
  try { if (agent.city) copCountInCity = (await Q.getAgentsByArchetypeInCity('cop', agent.city)).length; } catch {}
  try { if (agent.city) rivalCountInCity = (await Q.getAgentsByArchetypeInCity('crime_boss', agent.city)).length; } catch {}

  let activeCityEvents: Array<{ title: string; event_type: string }> = [];
  try {
    if (agent.city) {
      const rows = await rawQuery<any>(`SELECT title, event_type FROM city_events WHERE city = ? AND ends_at > datetime('now') LIMIT 3`, [agent.city]);
      activeCityEvents = rows ?? [];
    }
  } catch {}

  let recentMessages: string[] = [];
  try {
    if (agent.primary_player_id) {
      const msgs = await Q.getMessages(agent.primary_player_id, agent.id, 5);
      recentMessages = msgs.map(m => `${m.from_type === 'player' ? 'Them' : 'You'}: ${m.content}`);
    }
  } catch {}

  let targetPlayerInfo: Record<string, any> = {};
  try {
    if (agent.primary_player_id) {
      const player = await Q.getPlayer(agent.primary_player_id);
      if (player) {
        targetPlayerInfo = {
          targetName: (player as any).street_name ?? player.username,
          targetCity: player.city, targetHeat: player.heat ?? 0,
          targetStatus: player.status, targetRep: player.street_reputation ?? 0,
          targetCashDirty: player.cash_dirty ?? 0, targetCashClean: player.cash_clean ?? 0,
        };
      }
    }
  } catch {}

  let innerVoice: string[] = [];
  try {
    if (agentTraits) {
      innerVoice = buildInnerVoice(agentTraits, agentType, agentAmbitions, {
        timePeriod: getCurrentTimePeriod(agent.city ?? undefined),
        locationType: agent.venue_id ? 'venue' : 'street',
        isWeekend: isWeekendNow(agent.city ?? undefined),
        cityHeat: agent.heat ?? 0,
        copPresence: copCountInCity > 0 ? Math.min(100, copCountInCity * 5) : undefined,
        cashOnPerson: agent.cash ?? 0,
        hasActiveCase: !!agentState?.active_case_target,
      });
    }
  } catch {}

  let earIntel: string[] = [];
  try {
    const intel = await Q.getActiveAgentIntelByCity(agent.id, agent.city ?? '');
    earIntel = intel.slice(0, 6).map(i => {
      const content = (i as any).content ?? (i as any).detail ?? i.title ?? '';
      return content && content !== 'undefined' ? content : `${i.intel_category}: street tip`;
    }).filter(Boolean);
  } catch {}

  let notebookBlock = '';
  try {
    let notebook = getStrategicNotebook(agentState);
    notebook = expireStaleEntries(notebook, Date.now());
    notebook = decayImportance(notebook, Date.now());
    const obs = notebook.observations?.slice(0, 3).map((o: any) => o.text ?? o).filter(Boolean);
    if (obs?.length) notebookBlock = obs.join('. ');
  } catch {}

  return {
    agent, agentType, agentState, agentTraits, agentAmbitions,
    memoryContext, realCityHeat: agent.heat ?? 0, marketConditions,
    copCountInCity, rivalCountInCity, activeCityEvents, recentMessages,
    targetPlayerInfo, innerVoice, earIntel, notebookBlock,
  };
}

// ════════════════════════════════════════════════════════════
// TRAIT-DRIVEN PROSE ENGINE
// ════════════════════════════════════════════════════════════

/** Pick a sentence variant based on a trait value. */
function byTrait(
  traits: PersonaTraits | undefined,
  traitName: keyof PersonaTraits,
  high: string,    // trait >= 65
  mid: string,     // trait 35-64
  low: string,     // trait < 35
  vars?: Record<string, string | number>,
): string {
  const val = (traits as any)?.[traitName] ?? 50;
  let text = val >= 65 ? high : val < 35 ? low : mid;
  if (vars) for (const [k, v] of Object.entries(vars)) text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
  return text;
}

/** Pick from dominant trait — first matching high trait wins. */
function byDominant(
  traits: PersonaTraits | undefined,
  options: Array<{ trait: keyof PersonaTraits; threshold: number; text: string }>,
  fallback: string,
  vars?: Record<string, string | number>,
): string {
  if (!traits) return applyVars(fallback, vars);
  for (const opt of options) {
    if (((traits as any)[opt.trait] ?? 50) >= opt.threshold) return applyVars(opt.text, vars);
  }
  return applyVars(fallback, vars);
}

function applyVars(text: string, vars?: Record<string, string | number>): string {
  if (!vars) return text;
  for (const [k, v] of Object.entries(vars)) text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
  return text;
}

// ════════════════════════════════════════════════════════════
// ATMOSPHERE & PROSE HELPERS
// ════════════════════════════════════════════════════════════

const CITY_VIBES: Record<string, Record<string, string>> = {
  miami:       { cop: 'The radio crackles — another call from the Strip. Salt air and sirens.', dealer: 'Bass leaking from every club on the Strip. The air tastes like salt and money.', girlfriend: 'You can hear the bass from the Strip through your window. The city never sleeps.', default: 'Neon reflecting off wet pavement, palm trees swaying in the warm breeze.' },
  new_york:    { cop: 'Steam rising from the subway grates. The precinct smells like old coffee.', dealer: 'Sirens in the distance, steam from the grates. The city that never sleeps.', girlfriend: 'Car horns and distant sirens. Another night in the city.', default: 'Sirens in the distance, steam rising from the subway grates.' },
  chicago:     { cop: 'Wind cutting through the buildings. The station heater rattles.', dealer: 'Cold wind between the buildings. The El rumbles overhead.', default: 'Cold wind cutting between the buildings, the El rumbling overhead.' },
  houston:     { cop: 'Humid air, cicadas buzzing. The cruiser AC barely works.', dealer: 'Humid air thick enough to cut. Cicadas buzzing in the dark.', default: 'Humid air thick enough to cut, cicadas buzzing in the dark.' },
  los_angeles: { cop: 'Smog glowing orange under the streetlights. Traffic never stops.', dealer: 'The distant hum of the freeway, smog glowing orange.', default: 'The distant hum of the freeway, smog glowing orange under the streetlights.' },
  detroit:     { cop: 'Empty lots, boarded windows. The precinct is understaffed again.', dealer: 'Empty lots and boarded windows. Quiet of a city holding its breath.', default: 'Empty lots and boarded windows, the quiet of a city holding its breath.' },
  amsterdam:   { cop: 'Canal water lapping, bicycle bells. The coffeeshops glow warm.', dealer: 'Canal water lapping at the bridges, bicycle bells in the fog.', default: 'Canal water lapping at the bridges, bicycle bells in the fog.' },
  medellin:    { cop: 'Mountain air, distant cumbia. The station fan spins lazily.', dealer: 'Mountain air and distant cumbia, the smell of coffee and diesel.', default: 'Mountain air and distant cumbia, the smell of coffee and diesel.' },
  tijuana:     { cop: 'Border lights on the horizon. Gunshots — or fireworks — in the distance.', dealer: 'Border lights on the horizon, street vendors closing up.', default: 'Border lights on the horizon, street vendors closing up for the night.' },
};

function atmosphere(city: string, period: string, weekend: boolean, agentType: string): string {
  const vibes = CITY_VIBES[city] ?? CITY_VIBES.new_york;
  const vibe = vibes[agentType] ?? vibes.default ?? '';
  const cl = cityLabel(city);
  const day = weekend ? 'weekend' : 'weeknight';

  switch (period) {
    case 'the_peak':        return `Late ${day} night in ${cl}. ${vibe}`;
    case 'the_after_hours': return `After hours in ${cl}. The streets are thinning out. ${vibe}`;
    case 'the_fade':        return `Early morning in ${cl}. Dead quiet. ${vibe}`;
    case 'the_dawn':        return `Dawn breaking over ${cl}. ${vibe}`;
    case 'the_setup':       return `Afternoon in ${cl}. ${vibe}`;
    case 'the_ramp':        return `Evening in ${cl}. The energy is building. ${vibe}`;
    default:                return `${cl}. ${vibe}`;
  }
}

function cityLabel(city: string): string {
  const m: Record<string, string> = { new_york:'New York', miami:'Miami', chicago:'Chicago', houston:'Houston', los_angeles:'Los Angeles', detroit:'Detroit', amsterdam:'Amsterdam', medellin:'Medellín', tijuana:'Tijuana' };
  return m[city] ?? city;
}

function heatFeeling(heat: number, traits?: PersonaTraits): string {
  if (heat >= 90) return 'Death is one mistake away. Heat 90+. Every second on the street is borrowed time.';
  if (heat >= 75) return byTrait(traits, 'fearFactor',
    `Heat ${Math.round(heat)}. Your hands are shaking. Suppliers refuse you. Arrest is imminent. Every instinct screams run.`,
    `Heat ${Math.round(heat)}. Suppliers refuse you. Arrest imminent. Flee or lay low.`,
    `Heat ${Math.round(heat)}. Running hot but you have been here before. Still, suppliers are shutting doors.`);
  if (heat >= 50) return byTrait(traits, 'paranoia',
    `Heat ${Math.round(heat)}. You feel eyes everywhere. Unmarked cars, strangers lingering too long. They are building a case.`,
    `Heat ${Math.round(heat)}. Cops are watching. Time to think about travel or a bribe.`,
    `Heat ${Math.round(heat)}. Getting warm but nothing you cannot handle.`);
  if (heat >= 30) return `Heat ${Math.round(heat)}. Cops have noticed you. Stay cautious.`;
  if (heat > 5) return `Heat ${Math.round(heat)}. Low profile, nothing to worry about yet.`;
  return '';
}

function marketFeeling(drug: string, saturation: number): string {
  if (saturation > 1.5) return `${drug} is drowning the streets — too much supply, nobody buying, prices in the gutter`;
  if (saturation > 1.0) return `the ${drug} market is oversaturated, prices soft`;
  if (saturation < 0.3) return `${drug} is scarce — buyers paying top dollar, serious money to be made`;
  if (saturation < 0.6) return `${drug} supply is tight, good margins`;
  return `the ${drug} market is steady`;
}

function caseFeeling(strength: number, traits?: PersonaTraits): string {
  if (strength >= 80) return 'rock solid — enough for an arrest and conviction any day now';
  if (strength >= 60) return byDominant(traits, [
    { trait: 'ambitionLevel', threshold: 65, text: 'strong and getting stronger — a few more shifts and this is your collar' },
    { trait: 'paranoia', threshold: 65, text: 'strong but something still does not add up — you double-check the evidence chain' },
  ], 'strong — a few more pieces and you can move');
  if (strength >= 40) return 'building — you know they are dirty but need harder evidence';
  if (strength >= 20) return 'thin — patterns and suspicions but nothing that holds up in court yet';
  return 'barely started — a hunch and some surveillance notes';
}

function letterFor(idx: number): string { return String.fromCharCode(65 + idx); }

function pickVoice(lines: string[], max: number = 2): string {
  return lines.slice(0, max).map(l => `"${l}"`).join(' ');
}

function intelBlock(intel: string[]): string {
  if (intel.length === 0) return '';
  const valid = intel.filter(i => i && i !== 'undefined' && i.length > 3);
  if (valid.length === 0) return '';
  return '\nWord on the street:\n' + valid.slice(0, 4).map(i => `- ${i}`).join('\n');
}

function memoryBlock(mem: string): string {
  if (!mem || mem.length < 10) return '';
  return `\nYou remember: ${mem.slice(0, 200)}`;
}

// ════════════════════════════════════════════════════════════
// WEAVE TARGET — render a person as narrative
// ════════════════════════════════════════════════════════════

function weaveTarget(
  name: string, heat: number, rep: number, cash: number,
  status: string, drugFocus?: string, viewerTraits?: PersonaTraits,
): string {
  const parts: string[] = [];
  if (drugFocus) parts.push(`${name} runs ${drugFocus}`);
  else parts.push(name);

  if (heat >= 75) parts.push('and is burning hot — practically begging to get caught');
  else if (heat >= 50) parts.push(`with heat at ${Math.round(heat)} — getting sloppy, leaving traces`);
  else if (heat >= 30) parts.push(`at heat ${Math.round(heat)} — on the radar`);
  else parts.push('keeping a low profile');

  if (rep > 50) parts.push(`. People know the name. Rep ${Math.round(rep)}`);
  if (cash > 50000) parts.push(`. Sitting on serious cash`);
  if (status === 'in_jail') parts.push('. Currently locked up');
  if (status === 'probation') parts.push('. On probation — one wrong move and they are gone');

  return parts.join('') + '.';
}

// ════════════════════════════════════════════════════════════
// COP NARRATIVE
// ════════════════════════════════════════════════════════════

function buildCopNarrative(ctx: AgentWorldContext): NarrativePromptResult {
  const { agent, agentState, agentTraits, innerVoice, earIntel, memoryContext } = ctx;
  const rank = (agentState.rank as CopRank) ?? 'beat_cop';
  const attitude = (agentState.attitude as CopAttitude) ?? 'by_the_book';
  const caseStrength = agentState.case_strength ?? 0;
  const activeTarget = agentState.active_case_target ?? null;
  const iaHeat = agentState.ia_heat ?? 0;
  const corruption = agentState.corruption_level ?? 0;
  const city = agent.city ?? 'unknown';
  const period = getCurrentTimePeriod(city);
  const weekend = isWeekendNow(city);

  // Rank prose
  const rankMap: Record<string, string> = {
    beat_cop: 'beat cop pounding the pavement', detective: 'narcotics detective',
    lead_detective: 'lead detective running investigations', chief: 'police chief',
    undercover: 'undercover operative embedded in the scene',
    dea_agent: 'DEA agent hunting drug networks', dea_case_agent: 'DEA case agent building federal indictments',
    dea_field_agent: 'DEA field agent', dea_undercover: 'deep-cover federal operative', dea_director: 'DEA regional director',
    interpol_coordinator: 'Interpol coordinator', interpol_liaison: 'Interpol liaison officer', interpol_undercover: 'Interpol undercover',
    ia_investigator: 'Internal Affairs investigator', parole_officer: 'parole officer',
  };

  // Attitude voice
  const attVoice: Record<string, string> = {
    by_the_book: 'You believe in the system. Procedure exists for a reason and you follow it.',
    ambitious: 'You want that promotion more than anything. Results are what matter.',
    corrupt: 'The badge is a tool. Everyone has a price — including you.',
    sympathetic: 'You pick your battles. Small fish swim. You want the sharks.',
  };

  const system = `You are ${agent.name}. A ${rankMap[rank] ?? 'cop'} in ${cityLabel(city)}, 1996. ${attVoice[attitude] ?? ''} ${byTrait(agentTraits, 'paranoia', 'You trust nobody.', '', 'Maybe too trusting for a cop.')}
Pick the best action. Say why in your own words.
{"action":"A","intent":"..."}`;

  const lines: string[] = [];
  lines.push(atmosphere(city, period, weekend, 'cop'));
  lines.push('');

  // Active case — the heart of a cop's scene
  if (activeTarget && ctx.targetPlayerInfo.targetName) {
    const tn = ctx.targetPlayerInfo.targetName;
    const th = ctx.targetPlayerInfo.targetHeat ?? 0;
    const tr = ctx.targetPlayerInfo.targetRep ?? 0;
    const tc = (ctx.targetPlayerInfo.targetCashDirty ?? 0) + (ctx.targetPlayerInfo.targetCashClean ?? 0);

    // Case progress through attitude lens
    const caseText = byDominant(agentTraits, [
      { trait: 'ambitionLevel', threshold: 65, text: `You have been building a case on ${tn}. Your file is ${caseFeeling(caseStrength, agentTraits)}. If you crack this one, the chief will notice. Morrison closed two cases last month — you need this collar.` },
      { trait: 'paranoia', threshold: 65, text: `Your case on ${tn} — the evidence is ${caseFeeling(caseStrength, agentTraits)}. But something about this setup nags at you. You go over the source notes one more time.` },
      { trait: 'loyalty', threshold: 70, text: `The case on ${tn} is ${caseFeeling(caseStrength, agentTraits)}. You are following procedure to the letter. When this goes to court, every piece of evidence will be clean.` },
    ], `You have been working the ${tn} case. Your evidence is ${caseFeeling(caseStrength, agentTraits)}.`, { target: tn });

    lines.push(caseText);

    // Target as a person
    lines.push(weaveTarget(tn, th, tr, tc, ctx.targetPlayerInfo.targetStatus ?? 'active', agentState.drug_focus));

    if (caseStrength >= 70) lines.push('Your evidence is strong enough to make an arrest right now.');
    else if (caseStrength >= 50) {
      const ticksToArrest = Math.ceil((70 - caseStrength) / 0.35);
      lines.push(`A few more shifts of solid work and you could have enough for a warrant.`);
    }
  } else {
    // No active case
    lines.push(byDominant(agentTraits, [
      { trait: 'ambitionLevel', threshold: 65, text: 'Your desk is clean. No active cases. That is not how you make detective sergeant. Time to find a target.' },
      { trait: 'paranoia', threshold: 65, text: 'No active cases right now. But you can feel it — something is happening on the streets. You just need to find the thread.' },
    ], 'No active cases on your desk. A quiet shift, unless you go looking for trouble.'));
  }
  lines.push('');

  // Precinct politics
  if (iaHeat > 40) {
    lines.push(byTrait(agentTraits, 'fearFactor',
      'Internal Affairs has been sniffing around the precinct. Your stomach tightens every time they walk past your desk.',
      'IA is in the building. Everyone is walking on eggshells.',
      'IA is poking around again. Whatever. You keep your nose clean.'));
  }
  if (corruption > 30 && attitude === 'corrupt') {
    lines.push(`You have been cutting corners. Taking favors. The extra cash helps, but IA heat at ${Math.round(iaHeat)} means you need to be careful.`);
  }

  // Street awareness
  if (ctx.copCountInCity > 10) lines.push(`Plenty of badges on the street tonight — ${ctx.copCountInCity} cops in ${cityLabel(city)}. Resources are available.`);
  else if (ctx.copCountInCity < 5) lines.push(`Understaffed tonight — only ${ctx.copCountInCity} cops covering ${cityLabel(city)}. You are spread thin.`);

  // Market intel (cops notice this)
  for (const m of ctx.marketConditions.slice(0, 2)) {
    if (m.saturation > 1.2) lines.push(`The streets are flooded with ${m.drug_type}. That means more dealers, more transactions, more opportunities to catch someone.`);
    else if (m.saturation < 0.4) lines.push(`${m.drug_type} is scarce. When supply is low, dealers get desperate and sloppy.`);
  }

  // Intel
  const intel = intelBlock(earIntel);
  if (intel) lines.push(intel);

  // Memory
  if (memoryContext) lines.push(memoryBlock(memoryContext));

  // Inner voice
  const voice = pickVoice(innerVoice, 2);
  if (voice) lines.push('', voice);

  lines.push('');
  lines.push('What do you do?');
  lines.push('');

  const actions = getCopActions(ctx, activeTarget, caseStrength, rank, attitude);
  for (const a of actions) lines.push(`${a.letter}) ${a.label}`);

  return { system, user: lines.join('\n'), actions };
}

function getCopActions(ctx: AgentWorldContext, activeTarget: string | null, caseStrength: number, rank: CopRank, attitude: CopAttitude): NarrativeAction[] {
  const actions: NarrativeAction[] = [];
  let idx = 0;
  const tn = ctx.targetPlayerInfo.targetName ?? 'the target';

  if (activeTarget && caseStrength < 80) {
    const gap = 80 - caseStrength;
    const shiftsLeft = Math.max(1, Math.ceil(gap / 5)); // ~5 case strength per action
    actions.push({ letter: letterFor(idx++), label: `Keep building the case on ${tn} — about ${shiftsLeft} more shifts of solid work to reach warrant strength (currently ${Math.round(caseStrength)}% of the way there)`, toolName: 'build_case', toolArgs: { target_player_id: activeTarget } });
  }
  if (activeTarget && caseStrength >= 70) {
    actions.push({ letter: letterFor(idx++), label: `Make the arrest on ${tn} — evidence at ${Math.round(caseStrength)}%, strong enough for conviction. Take them down now.`, toolName: 'do_nothing', toolArgs: { _action: 'arrest', target_player_id: activeTarget } });
  }
  if (activeTarget && caseStrength >= 30 && caseStrength < 70) {
    actions.push({ letter: letterFor(idx++), label: `Request a warrant on ${tn} — case at ${Math.round(caseStrength)}%, enough for a search but not an arrest yet`, toolName: 'do_nothing', toolArgs: { _action: 'request_warrant', target_player_id: activeTarget } });
  }
  if (!activeTarget) {
    actions.push({ letter: letterFor(idx++), label: `Start looking for a new target — the highest-heat dealer in ${cityLabel(ctx.agent.city ?? '')} needs attention`, toolName: 'do_nothing', toolArgs: { _action: 'find_new_target' } });
  }
  if (activeTarget && caseStrength >= 30) {
    actions.push({ letter: letterFor(idx++), label: 'Share your intel with another department — get federal or DEA eyes on this', toolName: 'do_nothing', toolArgs: { _action: 'share_intel', target_player_id: activeTarget } });
  }
  if (attitude === 'corrupt' && activeTarget && caseStrength > 20) {
    actions.push({ letter: letterFor(idx++), label: 'Lose some evidence — make the case weaker, but IA might be watching', toolName: 'do_nothing', toolArgs: { _action: 'corrupt_sabotage', target_player_id: activeTarget } });
  }
  actions.push({ letter: letterFor(idx++), label: 'Quiet shift — catch up on paperwork, let things develop on their own', toolName: 'do_nothing', toolArgs: {} });

  return actions;
}

// ════════════════════════════════════════════════════════════
// SUPPLIER NARRATIVE
// ════════════════════════════════════════════════════════════

function buildSupplierNarrative(ctx: AgentWorldContext): NarrativePromptResult {
  const { agent, agentState, agentTraits, innerVoice, earIntel, memoryContext } = ctx;
  const sourceLevel = agentState.source_level ?? agentState.tier ?? 1;
  const drugFocus = agentState.drug_focus ?? 'product';
  const city = agent.city ?? 'unknown';
  const period = getCurrentTimePeriod(city);
  const weekend = isWeekendNow(city);
  const cash = agent.cash ?? 0;

  const levelVoice = sourceLevel >= 3 ? 'You run a serious import operation' : sourceLevel >= 2 ? 'You run a mid-level supply chain' : 'You work the street-level supply game';

  const system = `You are ${agent.name}. ${drugFocus} supplier in ${cityLabel(city)}, 1996. ${levelVoice}. ${byTrait(agentTraits, 'paranoia', 'Trust nobody. One hot customer brings heat to your whole operation.', 'Business is business. Keep it professional.', 'You take care of your people.')}
Pick the best action. Say why in your own words.
{"action":"A","intent":"..."}`;

  const lines: string[] = [];
  lines.push(atmosphere(city, period, weekend, 'default'));
  lines.push('');

  // Business state
  lines.push(`${levelVoice} out of ${cityLabel(city)}. Cash on hand: $${Math.round(cash).toLocaleString()}.`);

  // Customer relationship — the core tension
  if (ctx.targetPlayerInfo.targetName) {
    const tn = ctx.targetPlayerInfo.targetName;
    const th = ctx.targetPlayerInfo.targetHeat ?? 0;
    const heatCutoff = sourceLevel >= 3 ? 25 : sourceLevel >= 2 ? 40 : 60;

    if (th >= heatCutoff) {
      lines.push(byTrait(agentTraits, 'paranoia',
        `${tn} is way too hot — heat ${Math.round(th)}. Every instinct tells you to cut this one loose before they bring the whole operation down. But they are a paying customer.`,
        `${tn} is running hot at ${Math.round(th)}. That kind of heat attracts attention to YOUR operation. Time to decide — loyalty or self-preservation.`,
        `${tn} has heat issues at ${Math.round(th)}. Risky, but you have been through worse together.`));
    } else if (th >= heatCutoff - 15) {
      lines.push(`${tn} has been a decent customer but their heat is climbing to ${Math.round(th)}. Keep an eye on it.`);
    } else {
      lines.push(byTrait(agentTraits, 'loyalty',
        `${tn} has been solid. Reliable buyer, pays on time, heat is low at ${Math.round(th)}. These are the customers you protect.`,
        `${tn} is buying steady. Heat is manageable at ${Math.round(th)}. Good business.`,
        `${tn} is fine for now. Heat ${Math.round(th)}. But loyalty goes both ways — they better stay clean.`));
    }
  }
  lines.push('');

  // Market
  for (const m of ctx.marketConditions) {
    if (m.drug_type === drugFocus || m.saturation > 1.2 || m.saturation < 0.4) {
      lines.push(marketFeeling(m.drug_type, m.saturation) + '.');
    }
  }

  // Cop awareness
  if (ctx.copCountInCity > 8) lines.push('Heavy police presence in the city right now. Keep movements minimal.');

  // Intel + memory + voice
  const intel = intelBlock(earIntel);
  if (intel) lines.push(intel);
  if (memoryContext) lines.push(memoryBlock(memoryContext));
  const voice = pickVoice(innerVoice, 2);
  if (voice) lines.push('', voice);

  lines.push('');
  lines.push('What do you do?');
  lines.push('');

  const actions = getSupplierActions(ctx, sourceLevel);
  for (const a of actions) lines.push(`${a.letter}) ${a.label}`);

  return { system, user: lines.join('\n'), actions };
}

function getSupplierActions(ctx: AgentWorldContext, sourceLevel: number): NarrativeAction[] {
  const actions: NarrativeAction[] = [];
  let idx = 0;
  const targetHeat = ctx.targetPlayerInfo.targetHeat ?? 0;
  const heatCutoff = sourceLevel >= 3 ? 25 : sourceLevel >= 2 ? 40 : 60;
  const targetId = ctx.agent.primary_player_id;
  const tn = ctx.targetPlayerInfo.targetName ?? 'the customer';

  if (targetId && targetHeat >= heatCutoff) {
    actions.push({ letter: letterFor(idx++), label: `Cut off ${tn} — they are too hot and the risk to your operation is not worth it`, toolName: 'cut_off', toolArgs: { target_player_id: targetId } });
  }
  if (targetId && targetHeat >= heatCutoff - 20) {
    actions.push({ letter: letterFor(idx++), label: `Warn ${tn} to cool down — give them a chance before you cut them off`, toolName: 'do_nothing', toolArgs: { _action: 'heat_warning', target_player_id: targetId } });
  }
  if (targetId) {
    actions.push({ letter: letterFor(idx++), label: `Offer product to ${tn} at current terms — business as usual`, toolName: 'offer_product', toolArgs: { target_player_id: targetId } });
  }
  if (targetId && sourceLevel >= 2) {
    actions.push({ letter: letterFor(idx++), label: `Introduce ${tn} to a higher-level connect — reward their loyalty with better access`, toolName: 'introduce_higher', toolArgs: { target_player_id: targetId } });
  }
  if (targetId) {
    actions.push({ letter: letterFor(idx++), label: 'Adjust pricing — change the terms based on market conditions', toolName: 'adjust_terms', toolArgs: { target_player_id: targetId } });
  }
  // WU money request — suppliers might front cash to keep a customer alive
  const wuAction = getMoneyRequestAction(ctx, idx);
  if (wuAction) {
    actions.push(wuAction.action);
    idx = wuAction.nextIdx;
  }

  actions.push({ letter: letterFor(idx++), label: 'Lay low — keep your head down, let the heat pass', toolName: 'do_nothing', toolArgs: {} });

  return actions;
}

// ════════════════════════════════════════════════════════════
// SYNDICATE NARRATIVE (crime_boss + ranked suppliers)
// ════════════════════════════════════════════════════════════

function buildSyndicateNarrative(ctx: AgentWorldContext): NarrativePromptResult {
  const { agent, agentState, agentTraits, innerVoice, earIntel, memoryContext } = ctx;
  const orgRank = agentState.org_rank ?? 'associate';
  const territory = agentState.territory_strength ?? 0;
  const city = agent.city ?? 'unknown';
  const period = getCurrentTimePeriod(city);
  const weekend = isWeekendNow(city);

  const rankVoice: Record<string, string> = {
    boss: 'You run this city. Every corner, every club, every dollar flows through you.',
    underboss: 'You are the underboss. The boss trusts you with everything. That trust is everything.',
    lieutenant: 'You are a lieutenant. Orders come from above. Your job is to execute and manage your captains.',
    captain: 'You are a captain. You run your block, manage your soldiers, keep the product moving.',
    soldier: 'You are on the street. A soldier. You hustle, you watch, you survive.',
    associate: 'You are connected but not made. Still proving yourself.',
  };

  const system = `You are ${agent.name}. ${(rankVoice[orgRank] ?? 'Part of the organization')} ${cityLabel(city)}, 1996. ${byTrait(agentTraits, 'ambitionLevel', 'You want more. Always more.', '', 'You know your place.')}
Pick the best action. Say why in your own words.
{"action":"A","intent":"..."}`;

  const lines: string[] = [];
  lines.push(atmosphere(city, period, weekend, 'dealer'));
  lines.push('');

  // Territory
  if (orgRank === 'boss' || orgRank === 'underboss') {
    lines.push(territory > 50 ? `Your grip on ${cityLabel(city)} is strong. The streets know who runs things.`
      : territory > 20 ? `You have a hold on ${cityLabel(city)} but rivals are circling. Every day is a fight to keep what is yours.`
      : `Your position in ${cityLabel(city)} is weak. The territory is contested and you need to assert control.`);

    if (ctx.rivalCountInCity > 5) lines.push(`${ctx.rivalCountInCity} independent operators in your city cutting into business. That cannot stand.`);
    if (ctx.copCountInCity > 10) lines.push(`Heavy police presence — ${ctx.copCountInCity} cops in the city. That is a lot of badges to dodge.`);
  } else if (orgRank === 'lieutenant' || orgRank === 'captain') {
    lines.push('Orders flow down from above. Your job is execution. The boss does not tolerate excuses.');
    if (agentState.cop_warning) lines.push('Word from above: cops are active. Reduce street activity.');
  } else {
    lines.push(byTrait(agentTraits, 'ambitionLevel',
      'You are on the street grinding. But you want more. You want your own block, your own crew.',
      'You are on the street. Eyes open. Moving product, watching for threats.',
      'Another day on the street. Keep your head down, do the work.'));
  }
  lines.push('');

  // Intel + memory + voice
  const intel = intelBlock(earIntel);
  if (intel) lines.push(intel);
  if (memoryContext) lines.push(memoryBlock(memoryContext));
  const voice = pickVoice(innerVoice, 2);
  if (voice) lines.push('', voice);

  lines.push('');
  lines.push('What do you do?');
  lines.push('');

  const actions = getSyndicateActions(ctx, orgRank);
  for (const a of actions) lines.push(`${a.letter}) ${a.label}`);

  return { system, user: lines.join('\n'), actions };
}

function getSyndicateActions(ctx: AgentWorldContext, orgRank: string): NarrativeAction[] {
  const actions: NarrativeAction[] = [];
  let idx = 0;

  if (orgRank === 'boss' || orgRank === 'underboss') {
    actions.push({ letter: letterFor(idx++), label: 'Survey the territory — check who is moving product and whether anyone is encroaching', toolName: 'do_nothing', toolArgs: { _action: 'survey_territory' } });
    actions.push({ letter: letterFor(idx++), label: 'Send orders down the chain — direct your lieutenants and captains', toolName: 'do_nothing', toolArgs: { _action: 'send_orders' } });
  }
  if (orgRank === 'lieutenant') {
    actions.push({ letter: letterFor(idx++), label: 'Execute standing orders from the boss — make things happen', toolName: 'do_nothing', toolArgs: { _action: 'execute_orders' } });
    actions.push({ letter: letterFor(idx++), label: 'Share cop intel down to your captains — warn them about police activity', toolName: 'do_nothing', toolArgs: { _action: 'share_intel_down' } });
  }
  if (orgRank === 'captain' || orgRank === 'soldier') {
    actions.push({ letter: letterFor(idx++), label: 'Re-up supply from your connect in the org — keep the product flowing', toolName: 'do_nothing', toolArgs: { _action: 'reup_supply' } });
    actions.push({ letter: letterFor(idx++), label: 'Approach a new independent dealer in the territory — expand the network', toolName: 'do_nothing', toolArgs: { _action: 'approach_dealer' } });
  }
  if (ctx.targetPlayerInfo.targetName) {
    actions.push({ letter: letterFor(idx++), label: `Reach out to ${ctx.targetPlayerInfo.targetName} — business or pressure`, toolName: 'do_nothing', toolArgs: { _action: 'send_message', target_player_id: ctx.agent.primary_player_id } });
  }
  actions.push({ letter: letterFor(idx++), label: 'Watch and wait — let things develop before making a move', toolName: 'do_nothing', toolArgs: {} });

  return actions;
}

// ════════════════════════════════════════════════════════════
// LAWYER NARRATIVE
// ════════════════════════════════════════════════════════════

function buildLawyerNarrative(ctx: AgentWorldContext): NarrativePromptResult {
  const { agent, agentState, agentTraits, innerVoice, earIntel, memoryContext } = ctx;
  const lawyerTier = agentState.lawyer_tier ?? 1;
  const feeRate = agentState.fee_rate ?? 1000;
  const city = agent.city ?? 'unknown';
  const period = getCurrentTimePeriod(city);
  const weekend = isWeekendNow(city);

  const tierVoice = lawyerTier >= 4 ? 'You are the best criminal defense attorney money can buy. Judges know your name. Prosecutors fear your cross-examinations.'
    : lawyerTier >= 3 ? 'You are a damn good lawyer with a solid track record. Your clients walk more often than not.'
    : lawyerTier >= 2 ? 'You are a competent criminal defense attorney. Decent track record, reasonable rates.'
    : 'You are an overworked public defender. Too many cases, not enough hours. But you do what you can.';

  const system = `You are ${agent.name}. Criminal defense lawyer in ${cityLabel(city)}, 1996. ${tierVoice}
Pick the best action. Say why in your own words.
{"action":"A","intent":"..."}`;

  const lines: string[] = [];
  lines.push(atmosphere(city, period, weekend, 'default'));
  lines.push('');

  // Client situation — the core
  if (ctx.targetPlayerInfo.targetName) {
    const tn = ctx.targetPlayerInfo.targetName;
    const th = ctx.targetPlayerInfo.targetHeat ?? 0;
    const status = ctx.targetPlayerInfo.targetStatus ?? 'active';

    if (status === 'in_jail' || status === 'in_prison') {
      lines.push(`Your client ${tn} is locked up. ${lawyerTier >= 3 ? 'You have seen worse situations. The key is finding weak spots in the prosecution evidence.' : 'You need to work on getting them out or at least reducing the time.'}`);
      // Case details
      lines.push(`The prosecution ${agentState.active_client_case_strength ? `has a case at about ${Math.round(agentState.active_client_case_strength)}% strength` : 'is building their case'}. ${agentState.active_client_case_strength >= 60 ? 'Strong evidence — you need to find procedural flaws or push for a plea.' : 'The evidence is not airtight. There are angles to work.'}`);
    } else if (th >= 50) {
      lines.push(byTrait(agentTraits, 'ambitionLevel',
        `Your client ${tn} is running hot — heat ${Math.round(th)}. An arrest is coming. If you get ahead of this, you can shape the outcome and bill accordingly.`,
        `${tn} is at heat ${Math.round(th)}. If they do not slow down, they will need you soon. Maybe a preemptive conversation is in order.`,
        `${tn} is getting themselves in trouble. Heat ${Math.round(th)}. You should probably warn them.`));
    } else {
      lines.push(`Your client ${tn} is doing alright. Heat ${Math.round(th)}. No active cases. Quiet is good.`);
    }
  } else {
    lines.push(byTrait(agentTraits, 'ambitionLevel',
      'No primary client right now. Time to find someone who needs representation — and can pay.',
      'A quiet day at the office. No clients in immediate need.',
      'Nobody needs you today. Maybe that is a good thing.'));
  }
  lines.push('');

  lines.push(`Your rate is $${Math.round(feeRate).toLocaleString()} per case. ${lawyerTier >= 3 ? 'Worth every penny.' : 'It keeps the lights on.'}`);

  // Intel + memory + voice
  const intel = intelBlock(earIntel);
  if (intel) lines.push(intel);
  if (memoryContext) lines.push(memoryBlock(memoryContext));
  const voice = pickVoice(innerVoice, 1);
  if (voice) lines.push('', voice);

  lines.push('');
  lines.push('What do you do?');
  lines.push('');

  const actions = getLawyerActions(ctx, lawyerTier);
  for (const a of actions) lines.push(`${a.letter}) ${a.label}`);

  return { system, user: lines.join('\n'), actions };
}

function getLawyerActions(ctx: AgentWorldContext, tier: number): NarrativeAction[] {
  const actions: NarrativeAction[] = [];
  let idx = 0;
  const targetId = ctx.agent.primary_player_id;
  const tn = ctx.targetPlayerInfo.targetName ?? 'your client';

  if (targetId) {
    actions.push({ letter: letterFor(idx++), label: `Work on weakening the case against ${tn} — find procedural issues, challenge evidence`, toolName: 'interfere_case', toolArgs: { target_player_id: targetId } });
    actions.push({ letter: letterFor(idx++), label: `Negotiate with the prosecution — push for a plea deal or reduced charges for ${tn}`, toolName: 'negotiate', toolArgs: { target_player_id: targetId } });
    if ((ctx.targetPlayerInfo.targetHeat ?? 0) >= 30) {
      actions.push({ letter: letterFor(idx++), label: `Work on reducing ${tn}'s heat through legal channels — file motions, create reasonable doubt`, toolName: 'reduce_heat', toolArgs: { target_player_id: targetId } });
    }
  }
  actions.push({ letter: letterFor(idx++), label: 'Look for new clients — find players who need representation and can pay', toolName: 'do_nothing', toolArgs: { _action: 'seek_clients' } });
  actions.push({ letter: letterFor(idx++), label: 'Quiet day at the office — review filings, wait for the phone to ring', toolName: 'do_nothing', toolArgs: {} });

  return actions;
}

// ════════════════════════════════════════════════════════════
// GIRLFRIEND NARRATIVE
// ════════════════════════════════════════════════════════════

function buildGirlfriendNarrative(ctx: AgentWorldContext): NarrativePromptResult {
  const { agent, agentState, agentTraits, innerVoice, earIntel, memoryContext, recentMessages, notebookBlock } = ctx;
  const archetype = agentState.girlfriend_archetype ?? agentState.archetype ?? 'unknown';
  const loyalty = agent.loyalty_to_player ?? agentState.loyalty ?? 50;
  const jealousy = agentTraits?.paranoia ?? agentState.jealousy ?? 30;
  const discretion = agentState.discretion ?? 50;
  const playerHeat = ctx.targetPlayerInfo.targetHeat ?? 0;
  const playerName = ctx.targetPlayerInfo.targetName ?? 'your man';
  const playerCash = (ctx.targetPlayerInfo.targetCashDirty ?? 0) + (ctx.targetPlayerInfo.targetCashClean ?? 0);
  const playerRep = ctx.targetPlayerInfo.targetRep ?? 0;
  const city = agent.city ?? 'unknown';
  const period = getCurrentTimePeriod(city);
  const weekend = isWeekendNow(city);
  const maintenance = agentState.maintenance_cost ?? 500;
  const lastGift = agentState.last_gift_tick ?? 0;
  const multiGf = (agentState.knows_about_others ?? false);

  // Archetype grouping
  const isStreet = ['stripper','survivor','waitress','bartender'].includes(archetype);
  const isScene = ['party_girl','scene_girl','club_promoter'].includes(archetype);
  const isConnected = ['socialite','model','heiress','boutique_owner','biz_daughter'].includes(archetype);
  const isDangerous = ['cops_daughter','chiefs_daughter','cartel_daughter','narco_princess','kingpin_daughter'].includes(archetype);
  const isProfessional = ['chemist_daughter','vet_daughter','doctor_daughter','lawyer_daughter'].includes(archetype);
  const archetypeLabel = archetype.replace(/_/g, ' ');

  // Authority — what she's allowed to do based on loyalty
  const authority = loyalty >= 65 ? 'act' : loyalty >= 40 ? 'assist' : 'observe';

  const system = `You are ${agent.name}. A ${archetypeLabel} in ${cityLabel(city)}, 1996. ${isStreet ? 'You grew up in the life. The streets taught you everything you know.' : isScene ? 'The nightlife is your world. You know every face, every deal, every whisper in the club.' : isConnected ? 'You come from money and status. You have expectations.' : isDangerous ? 'Your family is powerful and dangerous. Your love life is never simple.' : isProfessional ? 'Your family has connections that most people would kill for. Literally.' : 'You are who you are.'} ${byTrait(agentTraits, 'paranoia', 'You see everything. Every sideways glance, every half-truth.', '', 'You want to trust the people you love.')}
You are ${playerName}'s girl. Loyalty: ${Math.round(loyalty)}/100. Authority: ${authority}.
Pick the best action. Say why in your own words.
{"action":"A","intent":"..."}`;

  const lines: string[] = [];
  lines.push(atmosphere(city, period, weekend, 'girlfriend'));
  lines.push('');

  // Emotional state — the heart of a girlfriend's scene
  if (loyalty >= 70 && playerHeat < 40) {
    lines.push(`Things between you and ${playerName} are good. Really good. ${lastGift > 0 ? 'He brought you something nice recently.' : 'He has been present.'} You feel safe with him. ${playerRep > 50 ? 'People respect him. That means they respect you.' : ''}`);
  } else if (loyalty >= 70 && playerHeat >= 50) {
    lines.push(`You love ${playerName}. That has never been the question. But heat at ${Math.round(playerHeat)} means every cop car, every knock at the door, stops your heart. You lie awake wondering if tonight is the night he does not come home.`);
  } else if (loyalty >= 45) {
    lines.push(byTrait(agentTraits, 'paranoia',
      `Things with ${playerName} have been steady, but you notice things. The late nights. The phone calls he takes in the other room. Something is off.`,
      `You and ${playerName} are in a decent place. Comfortable. But comfortable is not the same as safe.`,
      `Things with ${playerName} are fine. Not perfect, but what relationship is?`));
  } else if (loyalty >= 25) {
    lines.push(`You are starting to wonder what you are doing with ${playerName}. You have given more than you have gotten back. ${lastGift === 0 ? 'He has not bought you anything in a while. You notice these things.' : ''} ${multiGf ? 'And you KNOW about the other woman. That is not something you can ignore.' : ''}`);
  } else {
    lines.push(`You are done. Almost done. One more bad night and you are packing a bag. ${playerName} has taken you for granted for the last time. ${multiGf ? 'Especially when he has someone else on the side.' : ''}`);
  }

  // Jealousy
  if (jealousy > 60) {
    lines.push(isStreet
      ? 'You know the game. You know what he does when you are not around. The jealousy burns but you have been here before.'
      : isConnected
      ? 'You did NOT sign up to be one of many. If he is stepping out, there will be consequences.'
      : isDangerous
      ? 'Your family would not approve of being disrespected. Neither do you.'
      : 'The jealousy sits in your chest like a hot coal. You try to ignore it but it is always there.');
  } else if (jealousy > 40) {
    lines.push('You try not to be jealous. But you notice things.');
  }

  // His situation through her eyes
  lines.push('');
  if (playerHeat >= 60) {
    lines.push(`${playerName} has been running way too hot — heat ${Math.round(playerHeat)}. You can feel the tension coming off him. The looking over his shoulder, the paranoia. Something bad is coming if he does not slow down.`);
  } else if (playerHeat >= 30) {
    lines.push(`${playerName} has some heat on him — ${Math.round(playerHeat)}. You hear things from ${isScene ? 'the club scene' : isConnected ? 'your social circle' : isDangerous ? 'your family' : isProfessional ? 'your father\'s world' : 'around the way'}. He should be more careful.`);
  } else {
    lines.push(`${playerName} is keeping a low profile. Good.`);
  }

  // Financial awareness
  if (playerCash > 100000) lines.push(`He is sitting on serious money. ${isConnected ? 'At least he can take care of you properly.' : 'That kind of cash draws attention.'}`);
  else if (playerCash > 20000) lines.push(`He has money. Not flashy money, but enough.`);
  else if (playerCash < 1000) lines.push(`He is basically broke. ${isConnected ? 'This is not what you signed up for.' : 'Times are hard but he needs to figure it out.'}`);

  // Gift/maintenance
  if (lastGift === 0) lines.push(`He has not bought you anything. ${isConnected ? 'You have standards. This is beneath you.' : 'A girl notices these things.'}`);

  // Her world — archetype-specific depth
  if (isScene) {
    lines.push(`You know every club, every promoter, every DJ in ${cityLabel(city)}. ${weekend ? 'It is the weekend — the city is alive and you should be out there.' : 'It is quiet tonight but the scene never sleeps.'}`);
  } else if (isConnected) {
    lines.push(`Your connections run deep — old money, new money, everyone who matters. ${playerRep > 40 ? 'His reputation opens some doors too.' : 'He needs more status if he wants to run in your circles.'}`);
  } else if (isDangerous) {
    const familyType = archetype.includes('cop') ? 'in law enforcement' : archetype.includes('lawyer') ? 'in the legal world' : 'in the cartel';
    lines.push(`Your family is ${familyType}. That makes everything more complicated. ${loyalty >= 60 ? 'But you chose him. For now.' : 'Sometimes you wonder if the risk is worth it.'}`);
  } else if (isProfessional) {
    const access = archetype === 'chemist_daughter' ? 'chemistry labs' : archetype === 'vet_daughter' ? 'veterinary supplies' : archetype === 'doctor_daughter' ? 'prescriptions' : 'legal connections';
    lines.push(`Your father has access to ${access}. ${loyalty >= 50 ? 'And what is yours is his, within reason.' : 'But that access comes with trust, and trust is earned.'}`);
  } else if (isStreet) {
    lines.push(`You have seen enough to know how the streets work. ${archetype === 'survivor' ? 'Discretion is survival. You keep your mouth shut and your eyes open.' : 'You know the players and the plays.'}`);
  }

  // Market awareness (only if she's savvy enough)
  if (authority !== 'observe') {
    for (const m of ctx.marketConditions) {
      if (m.saturation > 1.3) lines.push(`Word is the ${m.drug_type} market in ${cityLabel(city)} is flooded. Bad time to be moving product.`);
      else if (m.saturation < 0.4) lines.push(`${m.drug_type} is scarce in ${cityLabel(city)}. Someone who knows people could make a move.`);
    }
  }

  // Intel
  const intel = intelBlock(earIntel);
  if (intel) lines.push(intel);

  // Memory
  if (memoryContext) lines.push(memoryBlock(memoryContext));

  // Strategic notebook
  if (notebookBlock) lines.push(notebookBlock);

  // Recent messages
  if (recentMessages.length > 0) {
    lines.push('');
    lines.push('Recent messages between you:');
    for (const msg of recentMessages.slice(-3)) lines.push(`  ${msg}`);
  }

  // Inner voice
  const voice = pickVoice(innerVoice, 2);
  if (voice) lines.push('', voice);

  lines.push('');
  lines.push('What do you do?');
  lines.push('');

  const actions = getGirlfriendActions(ctx, loyalty, playerHeat, jealousy, authority, archetype);
  for (const a of actions) lines.push(`${a.letter}) ${a.label}`);

  return { system, user: lines.join('\n'), actions };
}

/**
 * Check if someone asked this agent for money via SMS.
 * Returns a WU send action if so, null otherwise.
 */
function getMoneyRequestAction(ctx: AgentWorldContext, idx: number): { action: NarrativeAction; nextIdx: number } | null {
  const { recentMessages, agent } = ctx;
  if (!recentMessages || recentMessages.length === 0) return null;

  // Look for money request patterns in recent messages FROM the player
  const moneyPatterns = /broke|starving|need.*money|send.*money|western union|help.*out|bad spot/i;
  const hasRequest = recentMessages.some(m => m.startsWith('Them:') && moneyPatterns.test(m));
  if (!hasRequest) return null;

  const targetId = agent.primary_player_id;
  if (!targetId) return null;

  // Only offer if agent has cash
  const agentCash = agent.cash ?? 0;
  if (agentCash < 50) return null;

  const pn = ctx.targetPlayerInfo.targetName ?? 'them';
  const suggestedAmount = Math.min(agentCash * 0.3, 500); // offer up to 30% of their cash, max $500

  return {
    action: {
      letter: letterFor(idx),
      label: `Send ${pn} money via Western Union — they asked for help and you can afford to help out`,
      toolName: 'do_nothing',
      toolArgs: { _action: 'wu_send_help', target_player_id: targetId, amount: Math.round(suggestedAmount) },
    },
    nextIdx: idx + 1,
  };
}

function getGirlfriendActions(ctx: AgentWorldContext, loyalty: number, playerHeat: number, jealousy: number, authority: string, archetype: string): NarrativeAction[] {
  const actions: NarrativeAction[] = [];
  let idx = 0;
  const targetId = ctx.agent.primary_player_id;
  const pn = ctx.targetPlayerInfo.targetName ?? 'him';
  const cl = cityLabel(ctx.agent.city ?? '');

  // ── Heat warning (any authority, heat must be notable) ──
  if (playerHeat >= 40 && targetId) {
    actions.push({ letter: letterFor(idx++), label: `Warn ${pn} about the heat — you have been hearing things and he needs to know before it is too late`, toolName: 'do_nothing', toolArgs: { _action: 'heat_warning', target_player_id: targetId } });
  }

  // ── Gather intel (any authority) ──
  actions.push({ letter: letterFor(idx++), label: `Work your connections — hit the streets, the clubs, wherever you hear things in ${cl}`, toolName: 'do_nothing', toolArgs: { _action: 'gather_intel' } });

  // ── Scout spot (assist+) ──
  if (authority !== 'observe') {
    actions.push({ letter: letterFor(idx++), label: 'Scout out a new spot — somewhere safe to do business that the cops do not know about yet', toolName: 'do_nothing', toolArgs: { _action: 'scout_spot' } });
  }

  // ── Make connection (act only — high trust required) ──
  if (authority === 'act' && targetId) {
    actions.push({ letter: letterFor(idx++), label: 'Use your network to find a new supplier connect — your people can open doors his people cannot', toolName: 'do_nothing', toolArgs: { _action: 'make_connection' } });
  }

  // ── Emotional actions ──
  if (jealousy > 50) {
    actions.push({ letter: letterFor(idx++), label: `Confront ${pn} — the jealousy is eating you alive and you need answers, now`, toolName: 'do_nothing', toolArgs: { _action: 'jealousy_event' } });
  }

  if (targetId) {
    actions.push({ letter: letterFor(idx++), label: `Send ${pn} a message — let him know you are thinking about him, that you are in this together`, toolName: 'do_nothing', toolArgs: { _action: 'supportive_message', target_player_id: targetId } });
  }

  // ── Archetype-specific actions ──
  if (archetype.includes('cop') || archetype.includes('chief')) {
    if (loyalty >= 50 && targetId) {
      actions.push({ letter: letterFor(idx++), label: `Ask your father about any active investigations — use the family connection to get inside information`, toolName: 'do_nothing', toolArgs: { _action: 'gather_intel', _source: 'family_law' } });
    }
  }
  if (archetype.includes('cartel') || archetype.includes('narco') || archetype.includes('kingpin')) {
    if (loyalty >= 55 && targetId) {
      actions.push({ letter: letterFor(idx++), label: `Reach out to your family contacts — see if you can smooth things over or open a new supply line`, toolName: 'do_nothing', toolArgs: { _action: 'make_connection', _source: 'family_cartel' } });
    }
  }
  if (archetype === 'chemist_daughter' || archetype === 'vet_daughter' || archetype === 'doctor_daughter') {
    if (loyalty >= 40 && targetId) {
      actions.push({ letter: letterFor(idx++), label: `Talk to your father about getting better supplies — his professional connections could help the operation`, toolName: 'do_nothing', toolArgs: { _action: 'gather_intel', _source: 'family_professional' } });
    }
  }

  // ── WU money request (if they asked for help) ──
  const wuAction = getMoneyRequestAction(ctx, idx);
  if (wuAction && loyalty >= 30) {
    actions.push(wuAction.action);
    idx = wuAction.nextIdx;
  }

  // ── Leave (low loyalty only) ──
  if (loyalty < 25 && targetId) {
    actions.push({ letter: letterFor(idx++), label: `Walk away — you have had enough. The risk, the neglect, all of it. You deserve better.`, toolName: 'do_nothing', toolArgs: { _action: 'leave' } });
  }

  // ── Idle ──
  actions.push({ letter: letterFor(idx++), label: 'Stay in tonight — lay low, take care of yourself, let things settle', toolName: 'do_nothing', toolArgs: {} });

  return actions;
}

// ════════════════════════════════════════════════════════════
// SNITCH NARRATIVE
// ════════════════════════════════════════════════════════════

function buildSnitchNarrative(ctx: AgentWorldContext): NarrativePromptResult {
  const { agent, agentState, agentTraits, innerVoice, earIntel, memoryContext } = ctx;
  const coverIntact = agentState.cover_intact !== false;
  const city = agent.city ?? 'unknown';
  const period = getCurrentTimePeriod(city);
  const weekend = isWeekendNow(city);
  const cash = agent.cash ?? 0;

  const system = `You are ${agent.name}. Street informant in ${cityLabel(city)}, 1996. You play both sides — cops pay for tips, dealers think you are one of them. ${byTrait(agentTraits, 'fearFactor', 'Every day you wonder if today is the day someone finds out.', 'The risk is the price of doing business.', 'You are not afraid. Information is power.')}
Pick the best action. Say why in your own words.
{"action":"A","intent":"..."}`;

  const lines: string[] = [];
  lines.push(atmosphere(city, period, weekend, 'default'));
  lines.push('');

  if (!coverIntact) {
    lines.push('Your cover is blown. Word is out that you have been talking to cops. Every dealer in the city knows your face. You are in danger — real danger.');
    lines.push(byTrait(agentTraits, 'fearFactor',
      'Your hands will not stop shaking. You need to get out of this city. Now.',
      'This is bad. You need to disappear for a while.',
      'So they know. That changes things, but you have survived worse.'));
    lines.push('');
    lines.push('What do you do?');
    lines.push('');
    const actions: NarrativeAction[] = [
      { letter: 'A', label: 'Lay low and pray people forget — stay off the streets, keep your head down', toolName: 'do_nothing', toolArgs: {} },
      { letter: 'B', label: 'Skip town — get out before someone finds you with a gun', toolName: 'do_nothing', toolArgs: { _action: 'flee' } },
    ];
    for (const a of actions) lines.push(`${a.letter}) ${a.label}`);
    return { system, user: lines.join('\n'), actions };
  }

  // Cover intact — the calculating snitch
  lines.push(`You have $${Math.round(cash).toLocaleString()} in your pocket. ${cash < 200 ? 'Money is tight. You need a score.' : cash > 2000 ? 'Sitting comfortable, but more is always better.' : 'Enough to get by, for now.'}`);
  lines.push('');

  lines.push('You have been watching. Listening. You know things that cops would pay good money for.');

  if (ctx.targetPlayerInfo.targetName) {
    const tn = ctx.targetPlayerInfo.targetName;
    const th = ctx.targetPlayerInfo.targetHeat ?? 0;
    lines.push(th >= 30
      ? byTrait(agentTraits, 'ambitionLevel',
          `${tn} is ${th >= 50 ? 'burning hot' : 'building heat'} at ${Math.round(th)}. The cops would pay well for what you know about this one. The question is whether the money is worth the risk.`,
          `${tn} at heat ${Math.round(th)} — ${th >= 50 ? 'a high-value target' : 'interesting enough'}. You could sell what you know.`,
          `${tn} is at ${Math.round(th)} heat. You could trade that information, but is it worth the exposure?`)
      : `${tn} is keeping clean. Heat only ${Math.round(th)}. Not much to sell on this one right now.`);
  }

  if (ctx.copCountInCity > 0) {
    lines.push(`${ctx.copCountInCity > 8 ? 'Plenty of cops' : ctx.copCountInCity > 4 ? 'Some cops' : 'A few cops'} in ${cityLabel(city)}. ${ctx.copCountInCity > 6 ? 'Easy to find a buyer for good intel.' : 'Finding the right cop takes work.'}`);
  }

  // Market awareness — valuable info
  for (const m of ctx.marketConditions.slice(0, 2)) {
    if (m.saturation > 1.2 || m.saturation < 0.4) {
      lines.push(`${marketFeeling(m.drug_type, m.saturation)}. That is useful information.`);
    }
  }

  // Risk reminder
  lines.push(byTrait(agentTraits, 'fearFactor',
    '\nEvery time you sell information, there is a chance someone finds out. And snitches do not last long on these streets. You feel it in your gut — the fear never goes away.',
    '\nThe risk is always there. One bad sale and your cover is done.',
    '\nYou have been doing this long enough to manage the risk.'));

  // Intel + memory + voice
  const intel = intelBlock(earIntel);
  if (intel) lines.push(intel);
  if (memoryContext) lines.push(memoryBlock(memoryContext));
  const voice = pickVoice(innerVoice, 2);
  if (voice) lines.push('', voice);

  lines.push('');
  lines.push('What do you do?');
  lines.push('');

  const actions = getSnitchActions(ctx, cash);
  for (const a of actions) lines.push(`${a.letter}) ${a.label}`);

  return { system, user: lines.join('\n'), actions };
}

function getSnitchActions(ctx: AgentWorldContext, cash: number): NarrativeAction[] {
  const actions: NarrativeAction[] = [];
  let idx = 0;
  const targetId = ctx.agent.primary_player_id;
  const targetHeat = ctx.targetPlayerInfo.targetHeat ?? 0;
  const tn = ctx.targetPlayerInfo.targetName;

  if (targetHeat >= 15 && ctx.copCountInCity > 0 && targetId) {
    actions.push({ letter: letterFor(idx++), label: `Sell info on ${tn ?? 'a dealer'} to a cop — risky, but pays $200-$1000 if the intel is good`, toolName: 'sell_info', toolArgs: { target_player_id: targetId } });
  }
  if (ctx.copCountInCity > 0) {
    actions.push({ letter: letterFor(idx++), label: 'Look for a hot target to sell info on — find someone the cops are interested in', toolName: 'do_nothing', toolArgs: { _action: 'find_snitch_target' } });
  }
  if (targetId && targetHeat >= 30) {
    actions.push({ letter: letterFor(idx++), label: `Warn ${tn ?? 'a dealer'} that cops are asking questions — build trust for bigger payoffs later`, toolName: 'do_nothing', toolArgs: { _action: 'cop_warning', target_player_id: targetId } });
  }
  actions.push({ letter: letterFor(idx++), label: 'Hit the streets — listen, watch, gather information you can sell later', toolName: 'do_nothing', toolArgs: { _action: 'gather_intel' } });
  actions.push({ letter: letterFor(idx++), label: 'Stay quiet tonight — being too active draws attention', toolName: 'do_nothing', toolArgs: {} });

  return actions;
}

// ════════════════════════════════════════════════════════════
// DEALER NARRATIVE (for AI dealers + companions via hybrid.ts)
// ════════════════════════════════════════════════════════════

export async function buildDealerNarrativePrompt(
  state: any, persona: any,
  actions: Array<{ action: string; hint: string; priority: number }>,
): Promise<{ system: string; user: string }> {
  const { player, inventory, connections, spots, crew, activeCases, marketStates } = state;
  const totalInventory = inventory.reduce((s: any, i: any) => s + i.quantity, 0);
  const totalCash = player.cash_dirty + player.cash_clean;
  const cityHeat = state.currentCityHeat ?? player.heat;
  const city = player.city ?? 'unknown';
  const hunger = (player as any).hunger ?? 0;
  const addiction = player.addiction_level ?? 0;
  const playerMode = (player as any).player_mode ?? 'business';
  const streetRep = player.street_reputation ?? 0;
  const traits = persona.traits ?? {};
  const isCompanion = !!(state.aiState?.bossPlayerId || player.boss_player_id);

  // SYSTEM
  const backstory = (persona.backstory ?? persona.paragraph ?? '').slice(0, 150);
  const stratLabel = persona.strategy === 'aggressive' ? 'takes big risks for big rewards' :
    persona.strategy === 'volume' ? 'moves maximum product' :
    persona.strategy === 'traveler' ? 'follows the money across cities' :
    persona.strategy === 'underground' ? 'stays hidden, works in shadows' :
    persona.strategy === 'cautious' ? 'slow and careful' : 'reliable and consistent';

  let system = `You are ${persona.name}. ${persona.drug} dealer in ${cityLabel(city)}, 1996. ${stratLabel}. ${byTrait(traits, 'paranoia', 'Trust nobody.', '', 'Maybe too trusting.')} ${byTrait(traits, 'ambitionLevel', 'You want the crown.', '', 'Content with what you have.')}`;
  system += `\nYou live to WIN. Cash is just fuel — VISIBLE ASSETS (cars, chains, property) are what counts. Hoard cash and you lose. Flex and you climb.`;
  if (backstory) system += `\n${backstory}`;
  if (isCompanion) system += `\nYou are a COMPANION. Authority ${state.aiState?.authorityLevel ?? 0}. Support the boss.`;
  system += `\nPick a number. Reply ONLY with the number.`;

  // USER
  const L: string[] = [];
  const period = getCurrentTimePeriod(city);
  const weekend = isWeekendNow(city);

  // Failure feedback
  const lastFail = (state as any)._lastFailure;
  if (lastFail) {
    if (lastFail.error === 'insufficient_funds') L.push(`Last buy failed — only $${Math.round(player.cash_dirty)} dirty cash.`);
    else if (lastFail.error === 'no_inventory') L.push('Tried to sell but stash is empty.');
    else if (lastFail.error === 'heat_refused') L.push('Supplier refused you — heat too high.');
    else L.push(`Last move failed: ${lastFail.error}.`);
    L.push('');
  }
  if ((state as any)._retryNudge) { L.push((state as any)._retryNudge); L.push(''); }

  // Trajectory awareness — failure patterns + momentum
  try {
    const { buildFailureNarrative, buildTrajectoryNarrative } = await import('../brain/trajectory.js');
    const traj = state.aiState?.trajectory;
    const failLines = buildFailureNarrative(traj);
    for (const fl of failLines) L.push(fl);
    const trajLines = buildTrajectoryNarrative(traj, totalCash, cityHeat, state.leaderboardRank ?? 0);
    for (const tl of trajLines) L.push(tl);
    if (failLines.length > 0 || trajLines.length > 0) L.push('');
  } catch { /* trajectory not available yet */ }

  // Atmosphere + time
  L.push(atmosphere(city, period, weekend, 'dealer'));
  if (period === 'the_fade') L.push('Streets dead. Robbery risk 3x. Prices crashed.');
  else if (period === 'the_after_hours') L.push('After hours. Robbery risk 2x. Premium prices but dangerous.');
  else if (period === 'the_peak') L.push(weekend ? 'Peak weekend — maximum demand, best prices.' : 'Peak hours — prices up, prime selling.');
  else if (period === 'the_evening') L.push('Evening — energy building, prices climbing.');
  L.push('');

  // Danger flags
  const hf = heatFeeling(cityHeat, traits);
  if (hf) L.push(hf);
  if (hunger >= 80) L.push(`STARVING (${Math.round(hunger)}/100). Death at 100. Make money NOW.`);
  else if (hunger >= 50) L.push(`Hungry (${Math.round(hunger)}/100). Need cash for food.`);
  if (addiction >= 80) L.push(`Addiction ${Math.round(addiction)} — overdose risk at 100. Rehab $5K.`);
  else if (addiction >= 50) L.push(`Addiction ${Math.round(addiction)} — costing ${addiction >= 75 ? '40%' : '25%'} on every deal.`);
  if (activeCases.length > 0) { const c = activeCases[0]; L.push(`Pending ${c.charges} case.${c.bail_amount ? ` Bail: $${Math.round(c.bail_amount)}.` : ''}`); }
  if (player.status === 'in_jail') L.push('IN JAIL. Post bail or make prison moves.');
  if (player.status === 'probation') L.push('On PROBATION. Extra heat on any crime.');

  // Robbery risk
  const hasMuscle = crew.some((c: any) => c.role === 'muscle');
  const hasLookout = crew.some((c: any) => c.role === 'lookout');
  const carrying = player.cash_dirty + totalInventory * 10;
  if (carrying > 5000 && !hasMuscle && !hasLookout && (period === 'the_fade' || period === 'the_after_hours' || playerMode === 'party')) {
    L.push('HIGH ROBBERY RISK — no crew, carrying valuables, dangerous hour.');
  }

  // Inner voice — personality reacting to the situation (placed early to color all decisions)
  if (state.innerVoice?.length > 0) {
    for (const v of state.innerVoice.slice(0, 2)) L.push(`"${v}"`);
  }

  // Reflection — LLM-generated gut reaction from reflect step (capped to avoid prompt overflow)
  if ((state as any)._reflection) {
    const refl = String((state as any)._reflection).slice(0, 150);
    L.push(`YOUR READ: ${refl}`);
  }

  // Action history — what you did recently and what happened (9B/2048 proprioception)
  const actionHist = state.aiState?._actionHistory as string[] | undefined;
  if (actionHist && actionHist.length > 0) {
    L.push('');
    L.push('YOUR LAST MOVES:');
    const recent = actionHist.slice(-7); // last 7 actions
    for (let i = 0; i < recent.length; i++) {
      L.push(`  ${i + 1}. ${recent[i]}`);
    }
    L.push('');
  }

  // Money + inventory
  L.push(`Cash: $${Math.round(totalCash).toLocaleString()} ($${Math.round(player.cash_dirty).toLocaleString()} dirty, $${Math.round(player.cash_clean).toLocaleString()} clean).`);
  if (player.cash_dirty > player.cash_clean * 3 && player.cash_dirty > 10000) L.push(`$${Math.round(player.cash_dirty / 1000)}K dirty — robbery magnet, invisible on leaderboard. Launder or buy assets.`);
  if (inventory.length > 0) {
    for (const i of inventory) {
      if (i.quantity > 0) L.push(`${i.quantity} ${i.drug_type} (bought $${Math.round(i.buy_price_per_unit ?? 0)}/ea${i.purity && i.purity < 100 ? `, ${i.purity}% pure` : ''}).`);
    }
  } else L.push('Stash empty — need product to sell.');

  // Assets + leaderboard
  if (state.ownedAssets?.length > 0) {
    L.push(`Assets: ${state.ownedAssets.map((a: any) => `${a.name} $${Math.round(a.value).toLocaleString()}${a.visible ? ' (visible)' : ''}${a.seizable ? ' (seizable)' : ''}`).join('; ')}.`);
  }
  const vv = state.visibleAssetValue ?? 0;
  const rk = state.leaderboardRank ?? 0;
  if (rk > 0) {
    L.push(`Ranked #${rk}. $${Math.round(vv).toLocaleString()} visible. ${state.ringLabel ?? 'street'} ring.`);
    if (state.leaderboardNearby?.length > 0) L.push(`Nearby: ${state.leaderboardNearby.slice(0, 3).map((n: any) => `#${n.rank} ${n.name} $${Math.round(n.value).toLocaleString()}`).join(', ')}.`);
    if (state.nextRingThreshold) { const gap = state.nextRingThreshold - vv; if (gap > 0) L.push(`$${Math.round(gap).toLocaleString()} to ${state.nextRing} ring.`); }
  }
  if (streetRep > 0) L.push(`Rep ${Math.round(streetRep)}. ${streetRep > 50 ? 'People know your name.' : streetRep > 20 ? 'Getting noticed.' : 'Building.'}`);

  const lifestyle = player.lifestyle_tier ?? 'homeless';
  if (lifestyle === 'homeless') L.push('Homeless — vulnerable.');
  const rentDebt = (player as any).rent_debt ?? 0;
  if (rentDebt > 0) L.push(`Rent debt: $${Math.round(rentDebt)}.`);
  L.push('');

  // Connections compressed
  const localConns = connections.filter((c: any) => c.city === player.city && c.status !== 'burned');
  if (localConns.length > 0) {
    const grouped = new Map<string, { count: number; tier: number; price: number; rel: number }>();
    for (const c of localConns) {
      const k = `${c.drug_type}_t${c.tier}`;
      const p = (c as any).price_per_unit ?? (c as any).buy_price ?? 0;
      const ex = grouped.get(k);
      if (ex) ex.count++; else grouped.set(k, { count: 1, tier: c.tier, price: p, rel: c.reliability_score ?? 50 });
    }
    for (const [k, g] of grouped) {
      const drug = k.split('_t')[0];
      L.push(`${g.count} ${drug} connect${g.count > 1 ? 's' : ''} tier ${g.tier}${g.price > 0 ? ` at $${Math.round(g.price)}/ea` : ''} (${g.rel >= 80 ? 'reliable' : g.rel >= 50 ? 'decent' : 'sketchy'}).`);
    }
    if (localConns.every((c: any) => c.tier === 1)) L.push('All tier 1 — worst prices. Buy 3+ times to tier up.');
  } else L.push(`No connections in ${cityLabel(city)}. Explore or travel.`);

  const otherConns = connections.filter((c: any) => c.city !== player.city && c.status !== 'burned');
  if (otherConns.length > 0) {
    const m = new Map<string, string[]>();
    for (const c of otherConns.slice(0, 8)) { if (!m.has(c.city)) m.set(c.city, []); m.get(c.city)!.push(`${c.drug_type} t${c.tier}`); }
    L.push(`Elsewhere: ${[...m.entries()].map(([c, d]) => `${c}: ${d.join(', ')}`).join(' | ')}.`);
  }

  // Top spots
  if (spots.length > 0) {
    const sorted = [...spots].sort((a: any, b: any) => b.demand_multiplier - a.demand_multiplier).slice(0, 3);
    for (const s of sorted) L.push(`${s.name}: ${s.demand_multiplier.toFixed(1)}x demand${s.cop_presence > 50 ? ' — COPS' : ''}.`);
    const und = state.undiscoveredSpotCount ?? 0;
    if (und > 0) L.push(`${und} undiscovered spots.`);
  } else L.push('No spots. EXPLORE to find selling locations.');

  // Market — only player's drug + 1 extreme opportunity
  if (marketStates?.length > 0) {
    const localMarket = marketStates.filter((m: any) => m.city === player.city);
    const myDrug = localMarket.find((m: any) => m.drug_type === persona.drug);
    if (myDrug) L.push(`${marketFeeling(myDrug.drug_type, myDrug.saturation)}.`);
    const bestOpp = localMarket.filter((m: any) => m.drug_type !== persona.drug && m.saturation < 0.4).sort((a: any, b: any) => a.saturation - b.saturation)[0];
    if (bestOpp) L.push(`${bestOpp.drug_type} is scarce — serious money to be made.`);
  }
  L.push('');

  // Crew
  if (crew.length > 0) {
    const idle = crew.filter((c: any) => !c.current_delegation).length;
    const prot = hasMuscle && hasLookout ? 'well-protected' : hasMuscle ? 'muscle only' : hasLookout ? 'lookout only' : 'unprotected';
    L.push(`Crew: ${crew.length} (${idle} idle). ${prot}.`);
    for (const c of crew.slice(0, 4)) {
      const loy = c.loyalty ?? 50;
      L.push(`  ${(c as any).agent_name ?? c.role}: ${c.role}, ${loy >= 70 ? 'loyal' : loy >= 40 ? 'ok' : loy >= 25 ? 'disgruntled' : 'hostile'} (${Math.round(loy)}), ${c.current_delegation ? 'working' : 'idle'}.`);
    }
  } else L.push('No crew. Exposed to robberies. Hire muscle ($500).');

  // Skills
  const skills = state.skills ?? {};
  const sp = Object.entries(skills).filter(([, v]) => (v as number) > 0);
  if (sp.length > 0) L.push(`Skills: ${sp.map(([k, v]) => `${k} ${Math.round(v as number)}`).join(', ')}.`);

  // Mode
  L.push(playerMode === 'party' ? 'PARTY MODE: 2x discovery, +50% robbery, addiction growing.' : 'Business mode: -10% buy prices, +15% crew efficiency.');

  // Girlfriend
  if (state.girlfriendState) { const gf = state.girlfriendState; L.push(`Girlfriend ${gf.name} (${gf.archetype ?? '?'}): loyalty ${Math.round(gf.loyalty ?? 50)}.`); }

  // Companion
  if (state.companionState && !isCompanion) {
    const cs = state.companionState;
    L.push(`Companion ${cs.name}: ${(player as any).companion_status === 'deployed' ? `deployed to ${cs.city}` : 'with you'}. Trust ${Math.round(cs.trustScore ?? 60)}, cash $${Math.round(cs.cash ?? 0)}.`);
  }

  // Social
  if (state.approachablePlayers?.length > 0) L.push(`Nearby dealers: ${state.approachablePlayers.slice(0, 3).map((p: any) => `${p.name} (trust ${Math.round(p.trust)})`).join(', ')}.`);

  // Pending P2P offers
  const pendingOffers = state.aiState?.pendingOffers ?? [];
  if (pendingOffers.length > 0) {
    for (const o of pendingOffers.slice(0, 2)) {
      L.push(`>> ${o.from_name ?? 'A dealer'} is offering you ${o.drug_type} at $${o.price_per_unit}/unit — cheaper than spots. ACCEPT IT.`);
    }
  }

  // Intel
  if (state.activeIntel?.length > 0) {
    L.push('\nThe Ear:');
    for (const i of state.activeIntel.slice(0, 5)) {
      const c = i.content ?? i.description ?? i.title ?? (i.detail ? `${i.intel_type}: ${i.detail}` : null);
      if (c && c !== 'undefined' && c.length > 20) L.push(`- ${c}`);
    }
  }

  // Inner voice — moved to earlier in prompt (after danger flags) for better personality presence

  // Plan
  if (state.notebookText) L.push(`\nYour plan: ${state.notebookText.slice(0, 150)}`);

  // Stash
  const st = state.stashTotal ?? 0;
  if (st > 0) L.push(state.companionState?.city === city ? `Stash: ${st} units (companion guarding).` : `Stash: ${st} units UNGUARDED.`);

  // Survival nudges
  if (totalCash < 100 && hunger > 50 && player.status === 'active') L.push('\nYOU ARE ABOUT TO STARVE. Sell, buy and flip, or explore. Do something or die.');

  // Forward-thinking hints
  if (totalInventory > 0 && (period === 'the_peak' || period === 'the_evening')) {
    L.push('Peak hours — selling now gets top dollar.');
  }
  const sourceCities = ['amsterdam', 'medellin', 'tijuana'];
  if (totalInventory > 0 && sourceCities.includes(city)) {
    L.push('Source city product — worth 3x more in US cities. Ship or travel.');
  }
  if (cityHeat > 50 && player.status === 'active') {
    L.push('Heat is high. Travel or lay low before you catch a case.');
  }
  const tierUpConns = connections.filter((c: any) => c.city === player.city && c.tier === 1 && (c.total_volume ?? 0) >= 2);
  if (tierUpConns.length > 0) {
    L.push('One more buy upgrades your connection — better prices, bigger orders.');
  }

  // ── FLEX DRIVE — the money burns ──
  // The code (hybrid.ts) controls WHEN buy_asset appears on the menu.
  // The prompt controls HOW BADLY they want it. Flex drive only fires
  // when the code has already decided they can afford to spend.
  const ownedAssetCount = state.ownedAssets?.length ?? 0;
  const leaderRank = state.leaderboardRank ?? 99;
  if (player.status === 'active') {
    // Hustle-first awareness — if broke or empty, push them to grind
    if (totalInventory === 0 && totalCash < 500) {
      L.push('\nBROKE with no product. Explore for connections or hustle something fast.');
    } else if (totalInventory === 0 && totalCash >= 1000) {
      L.push('\nEmpty stash. Re-up FIRST — you need product to make money.');
    }

    // The itch — scales with surplus cash. More money = louder voice.
    if (totalCash >= 10000) {
      L.push('\n>> $' + Math.round(totalCash / 1000) + 'K sitting in your pocket. Money talks — but ASSETS scream. Chains, cars, property. The leaderboard only sees what you OWN.');
    } else if (totalCash >= 5000 && ownedAssetCount < 2) {
      L.push('\n>> Cash is stacking. Time to start showing it. Buy something VISIBLE.');
    }

    // Crew hunger
    if (streetRep >= 10 && state.crew?.length === 0 && totalCash >= 2000) {
      L.push('Running solo with rep ' + Math.round(streetRep) + '. Hire a CREW — runners, lookouts, muscle. $500.');
    }

    // Competitive fire
    if (leaderRank > 10 && ownedAssetCount > 0) {
      L.push('Rank #' + leaderRank + '. Not good enough. More assets, bigger moves.');
    } else if (leaderRank <= 5 && leaderRank > 1) {
      L.push('Rank #' + leaderRank + ' — top 5. The crown is RIGHT THERE.');
    } else if (leaderRank === 1) {
      L.push('#1. Everyone is coming for you. Stay ahead.');
    }

    // Expense awareness
    const crewCount = state.crew?.length ?? 0;
    if (crewCount > 0 && totalCash < 3000) {
      L.push('WARNING: Low cash with ' + crewCount + ' crew on payroll. Sell product or they walk.');
    }
  }

  // ── PLANNING HORIZON — strategic context so the model thinks ahead ──
  {
    const planLines: string[] = [];

    // Trust grind toward introduction
    const bestDrugConn = connections
      .filter((c: any) => c.drug_type && c.status === 'active')
      .sort((a: any, b: any) => (b.reliability_score ?? 0) - (a.reliability_score ?? 0))[0];
    if (bestDrugConn && (bestDrugConn.reliability_score ?? 0) >= 40 && (bestDrugConn.reliability_score ?? 0) < 70) {
      const trust = bestDrugConn.reliability_score ?? 0;
      const gap = Math.round(70 - trust);
      const buysNeeded = Math.ceil(gap / 2); // ~2 trust per buy
      planLines.push(`Trust grind: T${bestDrugConn.tier} supplier at ${Math.round(trust)}% trust. ${gap} pts to introduction → ${buysNeeded} more buys.`);
    }

    // Net worth vs next ring
    const assetValue = state.totalAssetValue ?? 0;
    const ringThresholds = [0, 50000, 100000, 250000, 1000000, 5000000];
    const ringNames = ['Street', 'City', 'Faction', 'Cross-Faction', 'Source', 'Kingpin'];
    let nextRingIdx = ringThresholds.findIndex(t => assetValue < t);
    if (nextRingIdx > 0 && nextRingIdx < ringThresholds.length) {
      const gap = ringThresholds[nextRingIdx] - assetValue;
      planLines.push(`Ring: ${ringNames[nextRingIdx - 1]} → ${ringNames[nextRingIdx]} needs $${Math.round(gap).toLocaleString()} more in assets.`);
    }

    // Addiction danger
    if (addiction >= 30 && addiction < 51) {
      const gapToBlock = Math.round(51 - addiction);
      planLines.push(`Addiction ${Math.round(addiction)}%. Selling blocked at 51. ${gapToBlock} pts away — consider rehab before it's too late.`);
    }

    // Active plan from notebook
    const activePlan = state.aiState?.activePlan ?? state.aiState?.strategicNotebook?.currentObjective;
    if (activePlan) {
      planLines.push(`Your plan: ${String(activePlan).slice(0, 80)}`);
    }

    if (planLines.length > 0) {
      L.push('');
      L.push('THINKING AHEAD:');
      for (const pl of planLines) L.push(`  ${pl}`);
    }
  }

  L.push('\nPick number:');
  const sorted = [...actions].sort((a, b) => b.priority - a.priority).slice(0, 10);
  for (let i = 0; i < sorted.length; i++) L.push(`${i + 1}. ${sorted[i].action} — ${sorted[i].hint}`);

  return { system, user: L.join('\n') };
}

// ════════════════════════════════════════════════════════════
// DISPATCH + LLM CALLER
// ════════════════════════════════════════════════════════════

export function buildNarrativePrompt(ctx: AgentWorldContext): NarrativePromptResult {
  switch (ctx.agentType) {
    case 'cop': return buildCopNarrative(ctx);
    case 'supplier': return ctx.agentState.org_rank ? buildSyndicateNarrative(ctx) : buildSupplierNarrative(ctx);
    case 'crime_boss': return buildSyndicateNarrative(ctx);
    case 'lawyer': return buildLawyerNarrative(ctx);
    case 'girlfriend': return buildGirlfriendNarrative(ctx);
    case 'snitch': return buildSnitchNarrative(ctx);
    default: return {
      system: `You are ${ctx.agent.name}. Pick a letter.\n{"action":"A","intent":"..."}`,
      user: 'Nothing happening.\nA) Wait',
      actions: [{ letter: 'A', label: 'Wait', toolName: 'do_nothing', toolArgs: {} }],
    };
  }
}

export function parseNarrativeResponse(raw: string, actions: NarrativeAction[]): NarrativeDecisionResult | null {
  if (!raw || raw.length === 0) return null;

  const jsonMatch = raw.match(/\{[^}]*"action"\s*:\s*"([A-Za-z])"/);
  if (!jsonMatch) {
    const letterMatch = raw.match(/^(?:\*\*)?([A-Z])\)/m) ?? raw.match(/["']([A-Z])["']/) ?? raw.match(/\b([A-Z])\)\s/);
    if (letterMatch) {
      const letter = letterMatch[1].toUpperCase();
      const matched = actions.find(a => a.letter === letter);
      if (matched) return { toolName: matched.toolName, toolArgs: matched.toolArgs, intent: matched.label };
    }
    return null;
  }

  try {
    const jsonStart = raw.indexOf('{');
    const jsonEnd = raw.lastIndexOf('}');
    if (jsonStart === -1 || jsonEnd === -1) return null;
    const parsed = JSON.parse(raw.substring(jsonStart, jsonEnd + 1));
    const letter = (parsed.action ?? '').toUpperCase();
    const matched = actions.find(a => a.letter === letter);
    if (!matched) return null;
    return { toolName: matched.toolName, toolArgs: matched.toolArgs, intent: parsed.intent ?? matched.label };
  } catch {
    const letter = jsonMatch[1].toUpperCase();
    const matched = actions.find(a => a.letter === letter);
    if (matched) return { toolName: matched.toolName, toolArgs: matched.toolArgs, intent: matched.label };
    return null;
  }
}

export async function narrativeLLMDecision(agent: Agent): Promise<NarrativeDecisionResult | null> {
  if (!NARRATIVE_LLM_TYPES.has(agent.agent_type)) return null;

  const startMs = Date.now();
  const agentType = agent.agent_type;
  const ctx = await gatherAgentContext(agent);
  const { system, user, actions } = buildNarrativePrompt(ctx);

  if (actions.length === 0) { trackStat(agentType, false, Date.now() - startMs); return null; }

  // Only one action available and it's idle — skip the LLM call entirely
  if (actions.length === 1 && actions[0].toolName === 'do_nothing') {
    trackStat(agentType, true, Date.now() - startMs);
    return { toolName: 'do_nothing', toolArgs: actions[0].toolArgs, intent: 'nothing to do' };
  }

  const promptTokensEst = Math.round((system.length + user.length) / 4);
  narrativeLog(`[NARRATIVE] agent=${agent.name} type=${agentType} step=decide tokens~${promptTokensEst}`);

  const result = await chatCompletion({
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    temperature: 0.7, top_p: 0.8, max_tokens: 30,
  }, 15_000);

  const latencyMs = Math.round(result.latencyMs);

  if (result.error || !result.content) {
    trackStat(agentType, false, latencyMs);
    narrativeLog(`[NARRATIVE] agent=${agent.name} type=${agentType} FAIL error=${result.error ?? 'empty'} latency=${latencyMs}ms`);
    return null;
  }

  const parsed = parseNarrativeResponse(result.content, actions);
  if (!parsed) {
    trackStat(agentType, false, latencyMs);
    narrativeLog(`[NARRATIVE] agent=${agent.name} type=${agentType} PARSE_FAIL latency=${latencyMs}ms output=${result.content.slice(0, 100)}`);
    return null;
  }

  trackStat(agentType, true, latencyMs);
  const inTokens = result.usage?.prompt_tokens ?? promptTokensEst;
  const outTokens = result.usage?.completion_tokens ?? Math.round(result.content.length / 4);
  _stats.totalInputTokens += inTokens;
  _stats.totalOutputTokens += outTokens;

  const hasSubAction = parsed.toolArgs._action != null;
  const isWaste = parsed.toolName === 'do_nothing' && !hasSubAction && actions.length > 1;
  if (isWaste) _stats.totalDoNothing++;
  const echoedIntent = parsed.intent === '...' || parsed.intent.length <= 3;
  if (echoedIntent) _stats.totalEchoedIntent++;

  const wf = isWaste ? ' WASTE:idle' : '';
  const ef = echoedIntent ? ' WASTE:echo' : '';
  narrativeLog(`[NARRATIVE] agent=${agent.name} type=${agentType} action=${parsed.toolName} latency=${latencyMs}ms in=${inTokens} out=${outTokens}${wf}${ef} intent="${parsed.intent.slice(0, 80)}"`);

  try {
    await recordGameMemory(agent.id, agent.primary_player_id ?? 'system', 'agent_decision', `[narrative] ${parsed.intent}`, ['narrative_decision', agentType]);
  } catch {}

  return parsed;
}
