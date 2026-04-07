/**
 * Delegation lifecycle — crew members execute their assigned tasks.
 */

import * as Q from '../db/queries.js';
import { CREW } from '../config/social.js';

/** Process crew delegations — crew members execute their assigned tasks */
export async function processDelegations(): Promise<void> {
  const allCrew = await Q.getAllActiveCrew();
  const delegLog: { total: number; byTask: Record<string, number>; arrests: number; totalRevenue: number } = {
    total: 0, byTask: {}, arrests: 0, totalRevenue: 0,
  };

  for (const cm of allCrew) {
    if (!cm.current_delegation) continue;

    const delegation = JSON.parse(cm.current_delegation);
    const player = await Q.getPlayer(cm.player_id);
    if (!player || !player.is_alive) {
      await Q.updateCrewMember(cm.id, { current_delegation: null });
      continue;
    }

    delegLog.total++;
    delegLog.byTask[delegation.task_type] = (delegLog.byTask[delegation.task_type] ?? 0) + 1;

    switch (delegation.task_type) {
      case 'sell': {
        // Crew sells at a random discovered spot — small revenue per tick
        const spots = await Q.getDiscoveredSpots(cm.player_id, delegation.city ?? player.city!);
        if (spots.length === 0) break;
        const spot = spots[Math.floor(Math.random() * spots.length)];
        const revenue = 10 + Math.round(Math.random() * 40 * (cm.skill_level / 100));
        await Q.adjustCash(cm.player_id, revenue, 0);
        delegLog.totalRevenue += revenue;

        // Small arrest chance for crew
        if (Math.random() < CREW.sell_arrest_chance) {
          await Q.updateCrewMember(cm.id, { status: 'arrested' as any, current_delegation: null });
          await Q.adjustHeat(cm.player_id, 2);
          delegLog.arrests++;
          break;
        }
        break;
      }
      case 'lookout': {
        // Reduce cop_presence on nearby spots (not directly modifiable, so reduce player heat)
        await Q.adjustHeat(cm.player_id, -0.3);
        break;
      }
      case 'protect': {
        // Reduce heat gain passively (handled as flat reduction each tick)
        await Q.adjustHeat(cm.player_id, -0.2);
        break;
      }
      case 'deliver': {
        // Minor cash from delivery errands
        const earnings = 5 + Math.round(Math.random() * 20);
        await Q.adjustCash(cm.player_id, earnings, 0);
        delegLog.totalRevenue += earnings;
        break;
      }
    }
  }

  // Summary log
  if (delegLog.total > 0) {
    const taskParts = Object.entries(delegLog.byTask).map(([t, c]) => `${c} ${t}`).join(', ');
    const arrestPart = delegLog.arrests > 0 ? `, ${delegLog.arrests} arrested` : '';
    const revPart = delegLog.totalRevenue > 0 ? `, $${delegLog.totalRevenue} revenue` : '';
    console.log(`[delegation] ${delegLog.total} tasks executed: ${taskParts}${arrestPart}${revPart}`);
  } else {
    console.log(`[delegation] 0 active delegations (${allCrew.length} crew total)`);
  }
}
