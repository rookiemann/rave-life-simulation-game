/**
 * Agent Strategic Nudges — pre-computed motivational hints injected into
 * NPC agent prompts so the LLM makes contextually rational decisions.
 *
 * Mirror of the player nudge system in hybrid.ts, but for all 13 agent types.
 * Pure function: reads customData from agent-scheduler, returns 0-3 nudge strings.
 */

import type { PersonaTraits } from '../brain/types.js';
import type { AgentType } from '../config/agents.js';

// ── Personality-aware threshold scaling ──────────────────────

interface ThresholdMods {
  riskMultiplier: number;      // <1 = fire risk nudges earlier
  selfPreservationFirst: boolean;
  bossProtective: boolean;
  growthPriority: boolean;
}

function getThresholdMods(traits?: Partial<PersonaTraits>): ThresholdMods {
  if (!traits) return { riskMultiplier: 1, selfPreservationFirst: false, bossProtective: false, growthPriority: false };
  return {
    riskMultiplier: (traits.paranoia ?? 50) > 60 ? 0.7 : 1.0,
    selfPreservationFirst: (traits.fearFactor ?? 50) > 70,
    growthPriority: (traits.ambitionLevel ?? 50) > 70,
    bossProtective: (traits.loyalty ?? 50) > 70,
  };
}

// ── Per-type nudge generators ────────────────────────────────

function companionNudges(c: Record<string, any>, mods: ThresholdMods): string[] {
  const nudges: string[] = [];
  const bossDirty = c.targetCashDirty ?? 0;
  const bossHeat = c.targetHeat ?? 0;
  const bossVenues = c.venueCount ?? 0;

  if (bossDirty > 50000 && bossVenues === 0) {
    nudges.push(`Your boss has $${bossDirty.toLocaleString()} in dirty cash and no venue to launder it — tell them to buy a venue or launder`);
  }
  if (bossHeat >= 40 * mods.riskMultiplier) {
    nudges.push(`Boss heat is ${bossHeat}/100 — warn them to lay low or travel`);
  }
  if (c.ownCash > 500 && (c.loyalty ?? 50) < 40) {
    nudges.push('You feel underappreciated — maybe complain about your cut');
  }
  return nudges;
}

function supplierNudges(c: Record<string, any>, mods: ThresholdMods): string[] {
  const nudges: string[] = [];
  const customerHeat = c.targetHeat ?? 0;
  const tier = c.connectionTier ?? 1;
  const txCount = c.transactionCount ?? 0;

  const cutoffThreshold = 50 * mods.riskMultiplier;
  if (customerHeat >= cutoffThreshold) {
    nudges.push(`Your customer's heat is ${customerHeat}/100 — too hot, consider cutting them off or demanding a premium`);
  }
  if (txCount > 50 && tier < 3) {
    nudges.push(`${txCount} deals with this customer but they're still tier ${tier} — evaluate a tier upgrade`);
  }
  // Market flooded check
  if (c.marketConditions && Array.isArray(c.marketConditions)) {
    const focused = c.marketConditions.find((m: any) => m.drug_type === c.drugFocus);
    if (focused && (focused.saturation ?? 0) > 0.8) {
      nudges.push(`${c.drugFocus} market is flooded — raise prices or reduce supply`);
    }
  }
  return nudges;
}

function copNudges(c: Record<string, any>, mods: ThresholdMods): string[] {
  const nudges: string[] = [];
  const targetHeat = c.targetHeat ?? 0;
  const caseStrength = c.caseStrength ?? 0;
  const iaHeat = c.iaHeatLevel ?? 0;

  if (targetHeat >= 50 && caseStrength < 30) {
    nudges.push(`Target heat is ${targetHeat} but your case is only at ${caseStrength} — you need more evidence before they flee`);
  }
  if (caseStrength >= 70) {
    nudges.push(`Case strength is ${caseStrength}/100 — time to move, get the warrant and arrest`);
  }
  if (iaHeat > 30 * mods.riskMultiplier) {
    nudges.push(`Internal Affairs heat is ${iaHeat} — watch your step, keep things clean`);
  }
  return nudges;
}

function crewNudges(c: Record<string, any>, mods: ThresholdMods): string[] {
  const nudges: string[] = [];
  const wage = c.weeklyWage ?? 0;
  const loyalty = c.loyalty ?? 50;
  const bossHeat = c.targetHeat ?? 0;

  if (wage < 200 && (c.targetCashDirty ?? 0) > 20000) {
    nudges.push(`You make $${wage}/week while your boss sits on stacks — time to ask for a raise`);
  }
  if (bossHeat >= 60 * mods.riskMultiplier) {
    nudges.push(`Boss heat is ${bossHeat}/100 — am I going down with them?`);
  }
  if (loyalty < 30 && !mods.bossProtective) {
    nudges.push('Loyalty is running thin — maybe it\'s time to flip or find another crew');
  }
  return nudges;
}

function crimeBossNudges(c: Record<string, any>, mods: ThresholdMods): string[] {
  const nudges: string[] = [];
  const tribute = c.tributeCompliance ?? 'unknown';
  const venues = c.venueCount ?? 0;
  const threats = c.knownThreats ?? 'none';

  if (tribute === 'low' || tribute === 'slipping') {
    nudges.push('Tribute payments are slipping — time to enforce and remind people who runs this city');
  }
  if (threats !== 'none' && venues > 0) {
    nudges.push(`Active threats detected and you have ${venues} venues exposed — protect your assets`);
  }
  if (mods.growthPriority && c.territoryStrength < 50) {
    nudges.push('Territory is weak — expand operations or recruit more muscle');
  }
  return nudges;
}

function hitmanNudges(c: Record<string, any>, _mods: ThresholdMods): string[] {
  const nudges: string[] = [];
  const prob = c.successProb ?? 0;
  const contractStatus = c.contractStatus ?? 'no contract';

  if (contractStatus === 'active') {
    if (prob < 40) {
      nudges.push(`Success probability is only ${prob}% — wait for a better opportunity, don't waste the shot`);
    } else if (prob >= 70) {
      nudges.push(`${prob}% success probability — conditions are right, execute the contract now`);
    }
  }
  return nudges;
}

function lawyerNudges(c: Record<string, any>, _mods: ThresholdMods): string[] {
  const nudges: string[] = [];
  const caseStrength = c.caseStrength ?? 0;
  const clientHeat = c.targetHeat ?? 0;

  if (caseStrength >= 70) {
    nudges.push(`Case strength is ${caseStrength}/100 — interfere NOW before they get convicted`);
  }
  if (clientHeat >= 50 && caseStrength < 40) {
    nudges.push(`Client heat is ${clientHeat} — suggest they invest in better legal defense before it's too late`);
  }
  return nudges;
}

function snitchNudges(c: Record<string, any>, mods: ThresholdMods): string[] {
  const nudges: string[] = [];
  const ownHeat = c.ownHeat ?? 0;
  const targetHeat = c.targetHeat ?? 0;

  if (ownHeat >= 40 * mods.riskMultiplier) {
    nudges.push(`Your own heat is ${ownHeat}/100 — time to lay low or run before someone connects the dots`);
  }
  if (targetHeat >= 50 && ownHeat < 20) {
    nudges.push(`Target is hot at ${targetHeat} heat and you're clean — good time to sell more information`);
  }
  return nudges;
}

function chemicalSupplierNudges(c: Record<string, any>, mods: ThresholdMods): string[] {
  const nudges: string[] = [];
  const stock = c.precursorStock ?? 0;
  const underInvestigation = c.underInvestigation === 'yes';

  if (stock < 10) {
    nudges.push('Precursor stock is running low — raise prices or limit orders');
  }
  if (underInvestigation) {
    nudges.push('You\'re under investigation — stop all sales immediately and clean house');
  }
  if ((c.ownHeat ?? 0) >= 30 * mods.riskMultiplier) {
    nudges.push('Heat is building — rotate your drop locations');
  }
  return nudges;
}

function corruptVetNudges(c: Record<string, any>, mods: ThresholdMods): string[] {
  const nudges: string[] = [];
  const underInvestigation = c.underInvestigation === 'yes';
  const ownHeat = c.ownHeat ?? 0;

  if (underInvestigation) {
    nudges.push('Investigation active — shut down the diversion pipeline until it blows over');
  }
  if (ownHeat >= 30 * mods.riskMultiplier) {
    nudges.push(`Heat at ${ownHeat}/100 — rotate locations and reduce volume`);
  }
  return nudges;
}

function corruptDoctorNudges(c: Record<string, any>, mods: ThresholdMods): string[] {
  const nudges: string[] = [];
  const flagged = c.deaFlagged === 'yes';
  const fear = c.fearLevel ?? 'low';

  if (flagged) {
    nudges.push('DEA has flagged your prescriptions — stop writing scripts NOW');
  }
  if (fear === 'high' || fear === 'extreme') {
    nudges.push('Fear is overwhelming — reduce volume and only serve trusted patients');
  }
  return nudges;
}

function girlfriendNudges(c: Record<string, any>, mods: ThresholdMods): string[] {
  const nudges: string[] = [];
  const partnerHeat = c.targetHeat ?? 0;

  if (partnerHeat >= 50 * mods.riskMultiplier) {
    nudges.push(`Partner's heat is ${partnerHeat}/100 — warn them or consider leaving for your own safety`);
  }
  if (partnerHeat >= 80) {
    nudges.push('This is getting too dangerous — seriously think about walking away');
  }
  return nudges;
}

function familyNudges(c: Record<string, any>, _mods: ThresholdMods): string[] {
  const nudges: string[] = [];
  const worry = c.worry_level ?? Math.min(10, Math.round((c.targetHeat ?? 0) / 10));

  if (worry >= 7) {
    nudges.push('Your worry has reached a breaking point — confront them about what\'s going on');
  }
  if (worry >= 9) {
    nudges.push('Something terrible is going to happen — consider drastic action to protect your family');
  }
  return nudges;
}

// ── Main export ──────────────────────────────────────────────

const NUDGE_GENERATORS: Record<string, (c: Record<string, any>, mods: ThresholdMods) => string[]> = {
  companion: companionNudges,
  supplier: supplierNudges,
  cop: copNudges,
  crew_member: crewNudges,
  crime_boss: crimeBossNudges,
  hitman: hitmanNudges,
  lawyer: lawyerNudges,
  snitch: snitchNudges,
  chemical_supplier: chemicalSupplierNudges,
  corrupt_vet: corruptVetNudges,
  corrupt_doctor: corruptDoctorNudges,
  girlfriend: girlfriendNudges,
  family: familyNudges,
};

/**
 * Build 0-3 strategic nudge lines for an NPC agent based on game state
 * and personality traits. Injected into prompts as "WHAT YOU SHOULD BE
 * THINKING ABOUT" to drive rational, context-aware decisions.
 */
export function buildAgentStrategicNudges(
  agentType: string,
  customData: Record<string, any>,
  agentTraits?: Partial<PersonaTraits>,
): string[] {
  const generator = NUDGE_GENERATORS[agentType];
  if (!generator) return [];

  const mods = getThresholdMods(agentTraits);
  let nudges = generator(customData, mods);

  // Personality-based reordering
  if (mods.selfPreservationFirst) {
    // Move self-preservation nudges (heat, investigation, danger) to top
    const selfPres = nudges.filter(n => /heat|investigation|danger|run|safety|flagged|shut down/i.test(n));
    const other = nudges.filter(n => !selfPres.includes(n));
    nudges = [...selfPres, ...other];
  }

  return nudges.slice(0, 3);
}
