/**
 * Tool registry — collects all tools for the RaveLifePlugin.
 */

import type { ToolDefinition } from '../engine-shim/index.js';
import type { ToolExecutorFn } from '../engine-shim/index.js';

// Universal (3 real tools)
import { doNothingDef, doNothingExec, sendMessageDef, sendMessageExec, fleeDef, fleeExec } from './universal.js';
// Cop (6 real tools)
import { surveilTargetDef, surveilTargetExec, buildCaseDef, buildCaseExec, requestWarrantDef, requestWarrantExec, arrestDef, arrestExec, shareIntelCopDef, shareIntelCopExec, coordinateRaidDef, coordinateRaidExec } from './cop.js';
// Supplier (4 real tools)
import { offerProductDef, offerProductExec, cutOffDef, cutOffExec, introduceHigherDef, introduceHigherExec, adjustTermsDef, adjustTermsExec } from './supplier.js';
// Snitch (1 real tool)
import { sellInfoDef, sellInfoExec } from './snitch.js';
// Lawyer (3 real tools)
import { reduceHeatDef, reduceHeatExec, interfereCaseDef, interfereCaseExec, negotiateDef, negotiateExec } from './lawyer.js';
// Companion (4 real tools)
import { scoutAheadDef, scoutAheadExec, runErrandDef, runErrandExec, shareIntelDef, shareIntelExec, warnDef, warnExec } from './companion.js';
// Girlfriend (2 real tools)
import { complainDef, complainExec, leaveDef, leaveExec } from './girlfriend.js';
// Family (2 real tools)
import { confrontDef, confrontExec, worryDef, worryExec } from './family.js';
// Crew Member (4 real tools)
import { executeTaskDef, executeTaskExec, reportStatusDef, reportStatusExec, requestRaiseDef, requestRaiseExec, flipDef, flipExec } from './crew-member.js';
// Hitman (3 real tools)
import { surveilHitTargetDef, surveilHitTargetExec, executeHitDef, executeHitExec, abortHitDef, abortHitExec } from './hitman.js';
// Production Supplier (4 real tools)
import { sellPrecursorsDef, sellPrecursorsExec, sellVialsDef, sellVialsExec, writeScriptsDef, writeScriptsExec, refuseServiceDef, refuseServiceExec } from './production-supplier.js';
// Player Actions (3 tools)
import { buyAssetDef, buyAssetExec, sellAssetDef, sellAssetExec, upgradeLifestyleDef, upgradeLifestyleExec } from './player-actions.js';

export interface ToolEntry {
  definition: ToolDefinition;
  executor: ToolExecutorFn;
}

export function getAllTools(): ToolEntry[] {
  return [
    // Universal (3)
    { definition: doNothingDef, executor: doNothingExec },
    { definition: sendMessageDef, executor: sendMessageExec },
    { definition: fleeDef, executor: fleeExec },
    // Cop (6)
    { definition: surveilTargetDef, executor: surveilTargetExec },
    { definition: buildCaseDef, executor: buildCaseExec },
    { definition: requestWarrantDef, executor: requestWarrantExec },
    { definition: arrestDef, executor: arrestExec },
    { definition: shareIntelCopDef, executor: shareIntelCopExec },
    { definition: coordinateRaidDef, executor: coordinateRaidExec },
    // Supplier (4)
    { definition: offerProductDef, executor: offerProductExec },
    { definition: cutOffDef, executor: cutOffExec },
    { definition: introduceHigherDef, executor: introduceHigherExec },
    { definition: adjustTermsDef, executor: adjustTermsExec },
    // Snitch (1)
    { definition: sellInfoDef, executor: sellInfoExec },
    // Lawyer (3)
    { definition: reduceHeatDef, executor: reduceHeatExec },
    { definition: interfereCaseDef, executor: interfereCaseExec },
    { definition: negotiateDef, executor: negotiateExec },
    // Companion (4)
    { definition: scoutAheadDef, executor: scoutAheadExec },
    { definition: runErrandDef, executor: runErrandExec },
    { definition: shareIntelDef, executor: shareIntelExec },
    { definition: warnDef, executor: warnExec },
    // Girlfriend (2)
    { definition: complainDef, executor: complainExec },
    { definition: leaveDef, executor: leaveExec },
    // Family (2)
    { definition: confrontDef, executor: confrontExec },
    { definition: worryDef, executor: worryExec },
    // Crew Member (4)
    { definition: executeTaskDef, executor: executeTaskExec },
    { definition: reportStatusDef, executor: reportStatusExec },
    { definition: requestRaiseDef, executor: requestRaiseExec },
    { definition: flipDef, executor: flipExec },
    // Hitman (3)
    { definition: surveilHitTargetDef, executor: surveilHitTargetExec },
    { definition: executeHitDef, executor: executeHitExec },
    { definition: abortHitDef, executor: abortHitExec },
    // Production Supplier (4)
    { definition: sellPrecursorsDef, executor: sellPrecursorsExec },
    { definition: sellVialsDef, executor: sellVialsExec },
    { definition: writeScriptsDef, executor: writeScriptsExec },
    { definition: refuseServiceDef, executor: refuseServiceExec },
    // Player Actions (3)
    { definition: buyAssetDef, executor: buyAssetExec },
    { definition: sellAssetDef, executor: sellAssetExec },
    { definition: upgradeLifestyleDef, executor: upgradeLifestyleExec },
  ];
}
