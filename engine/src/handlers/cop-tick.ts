/**
 * Cop lifecycle — case building against high-heat players.
 * Phase 3: Intel sharing between departments + IA investigations.
 * Enhanced decay: cases decay faster when target is clean/inactive.
 */

import * as Q from '../db/queries.js';
import { COPS, INTEL_SHARING, INTEL_SHARING_CONFIG, IA_CONFIG } from '../config/law.js';
import { getAgentState, setAgentState } from '../db/agent-state.js';
import type { CopState, CopDepartment } from '../db/agent-state.js';
import { simLogger } from '../sim/sim-logger.js';
import { getPlayerGirlfriendBenefits, hasGirlfriendAbility } from '../engine/girlfriend.js';

/** Cops in each city build cases against high-heat players */
export async function processCopCaseBuilding(): Promise<void> {
  const players = await Q.getAlivePlayers();
  let casesBuilt = 0;

  for (const p of players) {
    if ((p.status !== 'active' && p.status !== 'probation') || !p.city) continue;

    // Drug-specific heat threshold: pharma cops notice earlier, marijuana cops care less
    const drugMod = COPS.drug_heat_threshold_modifier?.[p.drug_focus ?? ''] ?? 0;
    const effectiveThreshold = COPS.heat_threshold_build + drugMod;
    if (p.heat < effectiveThreshold) continue;

    // Find cops in the same city
    const cops = await Q.getAgentsByArchetypeInCity('cop', p.city);
    if (cops.length === 0) continue;

    // PREFER a cop already targeting this player (so case_strength accumulates
    // on one cop instead of being spread across random cops where decay erases it)
    let cop = cops.find(c => {
      const st = getAgentState<CopState>(c);
      return st.active_case_target === p.id;
    });
    if (!cop) {
      // No cop already targeting — find one WITHOUT any active target
      // NEVER steal a cop from an existing case (that resets their progress to 0)
      cop = cops.find(c => {
        const st = getAgentState<CopState>(c);
        return !st.active_case_target;
      });
      if (!cop) continue; // All cops busy — skip this player, don't reset anyone
    }

    const copState = getAgentState<CopState>(cop);

    // Ensure this cop is targeting the current player
    if (copState.active_case_target !== p.id) {
      copState.active_case_target = p.id;
      copState.case_strength = 0; // Reset when switching targets
    }

    // Build case — gain is based on player heat
    const heatMultiplier = Math.min(
      COPS.heat_multiplier_max,
      Math.max(COPS.heat_multiplier_min, p.heat / COPS.heat_multiplier_divisor)
    );
    const [minGain, maxGain] = COPS.build_base_gain;
    let gain = (minGain + Math.random() * (maxGain - minGain)) * heatMultiplier;

    // Girlfriend benefit: slow down case building
    try {
      const gfBenefits = await getPlayerGirlfriendBenefits(p.id);
      if (gfBenefits.heat_reduction > 0) {
        gain *= (1 - Math.min(0.5, gfBenefits.heat_reduction));
      }
    } catch { /* non-critical */ }

    // Girlfriend ability: case_building_slowdown (cops_daughter — father conflicted)
    try {
      if (await hasGirlfriendAbility(p.id, 'case_building_slowdown')) {
        gain *= 0.5;
      }
    } catch { /* non-critical */ }

    // Newbie protection — first 7 days, case building is drastically slowed
    if (p.created_at) {
      const { getVirtualNow } = await import('../sim/sim-clock.js');
      const playerAgeDays = (getVirtualNow() - new Date(p.created_at).getTime()) / (24 * 60 * 60 * 1000);
      if (playerAgeDays < (COPS.newbie_protection_days ?? 7)) {
        gain *= (COPS.newbie_case_build_mult ?? 0.25);
      }
    }

    copState.case_strength = Math.min(100, (copState.case_strength ?? 0) + gain);

    // Girlfriend benefit: heat_warning_ticks — early warning SMS when cops start building a case
    try {
      const gfBenefits = await getPlayerGirlfriendBenefits(p.id);
      if (gfBenefits.heat_warning_ticks > 0 && copState.case_strength >= 20 && copState.case_strength < 20 + gain + 1 && p.companion_id) {
        // First time case crosses 20 — girlfriend warns player
        await Q.sendMessage(p.companion_id, 'agent', p.id, 'player',
          'Heads up — my girl says cops are sniffing around. Be careful out there.');
      }
    } catch { /* non-critical */ }

    await Q.updateAgent(cop.id, { agent_state: setAgentState(copState) });
    simLogger.logLawEvent('case_build', { copId: cop.id, playerId: p.id, city: p.city, gain, newStrength: copState.case_strength });
    casesBuilt++;
  }

  if (casesBuilt > 0) {
    console.log(`[cops] case building: ${casesBuilt} cases progressed`);
  }
}

// ════════════════════════════════════════════════════════════
// INTEL SHARING — Phase 3
// ════════════════════════════════════════════════════════════

/** Cops with strong cases may share intel upward/across departments */
export async function processCopIntelSharing(): Promise<void> {
  const allAgents = await Q.getAllActiveAgents();
  const cops = allAgents.filter(a => a.agent_type === 'cop');
  let sharesThisTick = 0;
  const shareDirections: string[] = [];

  // Per-target cooldown: only ONE share per target per tick to prevent cascade
  const sharedTargetsThisTick = new Set<string>();

  for (const cop of cops) {
    if (sharesThisTick >= INTEL_SHARING_CONFIG.max_shares_per_tick) break;

    const state = getAgentState<CopState>(cop);
    if ((state.case_strength ?? 0) < INTEL_SHARING_CONFIG.min_case_strength_to_share) continue;
    if (!state.active_case_target) continue;

    // Skip if this target was already shared about this tick (prevents cascade)
    if (sharedTargetsThisTick.has(state.active_case_target)) continue;

    const sourceDept = state.department ?? 'municipal';

    // Municipal cops with strong cases share up to DEA
    if (sourceDept === 'municipal' && (state.case_strength ?? 0) >= 50) {
      const rule = INTEL_SHARING['municipal->dea'];
      if (rule && Math.random() < rule.probability) {
        const deaAgent = cops.find(c => {
          if (c.id === cop.id) return false;
          const cs = getAgentState<CopState>(c);
          return cs.department === 'dea' && !cs.active_case_target;
        });

        if (deaAgent) {
          const deaState = getAgentState<CopState>(deaAgent);
          const sharedStrength = (state.case_strength ?? 0) * (1 - rule.strength_degradation);
          deaState.active_case_target = state.active_case_target;
          deaState.case_strength = Math.min(100, (deaState.case_strength ?? 0) + sharedStrength);
          await Q.updateAgent(deaAgent.id, { agent_state: setAgentState(deaState) });
          sharesThisTick++;
          shareDirections.push('municipal->dea');
          sharedTargetsThisTick.add(state.active_case_target);
          simLogger.logLawEvent('intel_share', { from: cop.id, to: deaAgent.id, direction: 'municipal->dea', target: state.active_case_target, strength: sharedStrength });
        }
      }
    }

    // DEA shares downward to local departments
    if (sourceDept === 'dea' && (state.case_strength ?? 0) >= 40) {
      // Skip if already shared about this target
      if (sharedTargetsThisTick.has(state.active_case_target)) continue;
      const rule = INTEL_SHARING['dea->municipal'];
      if (rule && Math.random() < rule.probability) {
        // Find a municipal cop in the target's city
        const target = state.active_case_target ? await Q.getPlayer(state.active_case_target) : null;
        if (target?.city) {
          const localCop = cops.find(c => {
            if (c.id === cop.id) return false;
            const cs = getAgentState<CopState>(c);
            return cs.department === 'municipal' && c.city === target.city && !cs.active_case_target;
          });

          if (localCop) {
            const localState = getAgentState<CopState>(localCop);
            const sharedStrength = (state.case_strength ?? 0) * (1 - rule.strength_degradation);
            localState.active_case_target = state.active_case_target;
            localState.case_strength = Math.min(100, (localState.case_strength ?? 0) + sharedStrength);
            await Q.updateAgent(localCop.id, { agent_state: setAgentState(localState) });
            sharesThisTick++;
            sharedTargetsThisTick.add(state.active_case_target);
          }
        }
      }
    }

    // Cross-city municipal sharing (when target travels)
    if (sourceDept === 'municipal' && (state.case_strength ?? 0) >= 30) {
      // Skip if already shared about this target
      if (sharedTargetsThisTick.has(state.active_case_target)) continue;
      const target = state.active_case_target ? await Q.getPlayer(state.active_case_target) : null;
      if (target && target.city !== cop.city) {
        const rule = INTEL_SHARING['municipal->municipal_cross_city'];
        if (rule && Math.random() < rule.probability) {
          const remoteCop = cops.find(c => {
            if (c.id === cop.id) return false;
            const cs = getAgentState<CopState>(c);
            return cs.department === 'municipal' && c.city === target.city && !cs.active_case_target;
          });

          if (remoteCop) {
            const remoteState = getAgentState<CopState>(remoteCop);
            const sharedStrength = (state.case_strength ?? 0) * (1 - rule.strength_degradation);
            remoteState.active_case_target = state.active_case_target;
            remoteState.case_strength = Math.min(100, (remoteState.case_strength ?? 0) + sharedStrength);
            await Q.updateAgent(remoteCop.id, { agent_state: setAgentState(remoteState) });
            sharesThisTick++;
            sharedTargetsThisTick.add(state.active_case_target);
          }
        }
      }
    }
  }

  if (sharesThisTick > 0) {
    console.log(`[cops] intel sharing: ${sharesThisTick} shares (${shareDirections.join(', ')})`);
  }
}

// ════════════════════════════════════════════════════════════
// IA INVESTIGATIONS — Phase 3
// ════════════════════════════════════════════════════════════

/** IA officers scan for corrupt cops and investigate them */
export async function processIAInvestigations(): Promise<void> {
  const allAgents = await Q.getAllActiveAgents();
  const cops = allAgents.filter(a => a.agent_type === 'cop');

  // Decay IA heat on all cops (investigations fade over time)
  for (const cop of cops) {
    const state = getAgentState<CopState>(cop);
    if ((state.ia_heat ?? 0) > 0) {
      state.ia_heat = Math.max(0, (state.ia_heat ?? 0) - IA_CONFIG.ia_heat_decay_per_tick);
      await Q.updateAgent(cop.id, { agent_state: setAgentState(state) });
    }
  }

  // Find corrupt cops exceeding threshold
  const dirtyBoys = cops.filter(c => {
    const state = getAgentState<CopState>(c);
    return (state.ia_heat ?? 0) >= IA_CONFIG.ia_heat_threshold && state.rank !== 'ia_investigator';
  });

  if (dirtyBoys.length === 0) return;

  // IA investigators take action
  const iaAgents = cops.filter(c => {
    const state = getAgentState<CopState>(c);
    return state.rank === 'ia_investigator';
  });

  for (const ia of iaAgents) {
    if (dirtyBoys.length === 0) break;

    // Target the most suspicious cop
    const target = dirtyBoys.sort((a, b) => {
      const sa = getAgentState<CopState>(a);
      const sb = getAgentState<CopState>(b);
      return (sb.ia_heat ?? 0) - (sa.ia_heat ?? 0);
    })[0];

    const targetState = getAgentState<CopState>(target);

    // Investigation result
    targetState.corruption_level = Math.max(0, (targetState.corruption_level ?? 0) - IA_CONFIG.corruption_reduction_on_bust);
    targetState.ia_heat = Math.max(0, (targetState.ia_heat ?? 0) - 20);
    await Q.updateAgent(target.id, { agent_state: setAgentState(targetState) });

    await Q.dispatchEvent('ia.investigation', {
      investigator_id: ia.id,
      target_cop_id: target.id,
      corruption_found: targetState.corruption_level,
      city: target.city,
    }, { energy: 0.6 });
  }
}
