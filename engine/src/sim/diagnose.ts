/**
 * Quick diagnostic — checks why players can't buy/sell in simulation.
 *
 * Usage: npx tsx src/sim/diagnose.ts
 */

import { getPool, closePool, query, queryOne, execute } from '../db/sqlite.js';
import * as Q from '../db/queries.js';
import { CITIES, STARTING, DRUGS } from '../config/game.js';
import { initializeNewPlayer } from '../game/player-init.js';
import { makePlayerDecision, formatAction } from './player-ai.js';

async function diagnose() {
  console.log('═══ RAVE LIFE — Simulation Diagnostic ═══\n');

  // 1. Check agent counts by type
  console.log('1. AGENT COUNTS BY TYPE:');
  const typeCounts = await query<{ agent_type: string; cnt: number }>(
    'SELECT agent_type, COUNT(*) AS cnt FROM agents GROUP BY agent_type ORDER BY cnt DESC'
  );
  for (const row of typeCounts) {
    console.log(`   ${row.agent_type}: ${row.cnt}`);
  }

  // 2. Supplier counts per city
  console.log('\n2. SUPPLIERS PER CITY:');
  for (const city of CITIES) {
    const suppliers = await Q.getSuppliersInCity(city);
    const withDrugFocus = await query<{ drug_focus: string; cnt: number }>(
      `SELECT JSON_UNQUOTE(JSON_EXTRACT(agent_state, '$.drug_focus')) AS drug_focus, COUNT(*) AS cnt
       FROM agents WHERE agent_type = 'supplier' AND city = ? AND status = 'active'
       GROUP BY drug_focus`,
      [city]
    );
    console.log(`   ${city}: ${suppliers.length} total — ${withDrugFocus.map(r => `${r.drug_focus}:${r.cnt}`).join(', ') || 'NONE'}`);
  }

  // 3. Check if JSON_EXTRACT comparison works
  console.log('\n3. JSON_EXTRACT COMPARISON TEST:');
  const directMatch = await query<{ cnt: number }>(
    "SELECT COUNT(*) AS cnt FROM agents WHERE agent_type = 'supplier' AND JSON_EXTRACT(agent_state, '$.drug_focus') = 'cocaine'",
  );
  const unquoteMatch = await query<{ cnt: number }>(
    "SELECT COUNT(*) AS cnt FROM agents WHERE agent_type = 'supplier' AND JSON_UNQUOTE(JSON_EXTRACT(agent_state, '$.drug_focus')) = 'cocaine'",
  );
  console.log(`   JSON_EXTRACT = 'cocaine':          ${directMatch[0]?.cnt ?? 0}`);
  console.log(`   JSON_UNQUOTE(JSON_EXTRACT) = 'cocaine': ${unquoteMatch[0]?.cnt ?? 0}`);
  if (directMatch[0]?.cnt !== unquoteMatch[0]?.cnt) {
    console.log('   ⚠ MISMATCH — JSON_EXTRACT returns quoted strings! Need JSON_UNQUOTE.');
  }

  // 4. Spot counts per city
  console.log('\n4. PUBLIC SPOTS PER CITY:');
  for (const city of CITIES) {
    const spots = await Q.getPublicSpotsInCity(city, 100);
    console.log(`   ${city}: ${spots.length} public spots`);
  }

  // 5. Test player creation + initialization
  console.log('\n5. TEST PLAYER INITIALIZATION:');
  const testCity = 'amsterdam';
  const testDrug = 'cocaine';
  try {
    const playerId = await Q.createPlayer({
      username: `diag_test_${Date.now()}`,
      street_name: 'DiagBot',
      city: testCity,
      drug_focus: testDrug,
      cash_dirty: STARTING.cash,
      lifestyle_tier: 'crash_pad',
    });
    console.log(`   Created player: ${playerId}`);

    const initResult = await initializeNewPlayer(playerId, testCity, testDrug);
    console.log(`   Connection: ${initResult.connectionId ?? 'NONE (!!)'}`);
    console.log(`   Beeper: ${initResult.beeperId}`);
    console.log(`   Companion: ${initResult.companionId ?? 'none'}`);
    console.log(`   Spots discovered: ${initResult.spotsDiscovered}`);

    // Check what connections exist
    const connections = await Q.getConnections(playerId);
    console.log(`   getConnections() returns: ${connections.length} connections`);
    for (const c of connections) {
      console.log(`     → id:${c.id} drug:${c.drug_type} city:${c.city} tier:${c.tier} status:${c.status}`);
    }

    // Check spots
    const spots = await Q.getDiscoveredSpots(playerId, testCity);
    console.log(`   getDiscoveredSpots(${testCity}): ${spots.length} spots`);

    // Check inventory
    const inventory = await Q.getInventory(playerId);
    console.log(`   getInventory(): ${inventory.length} items`);

    // Now test player decision
    const player = await Q.getPlayer(playerId);
    if (player) {
      const action = makePlayerDecision({
        player,
        inventory,
        connections,
        spots,
        tickNumber: 1,
        strategy: 'aggressive',
      });
      console.log(`   makePlayerDecision(): ${formatAction(action)}`);
      console.log(`   Action details: ${JSON.stringify(action.details)}`);

      // If it's a buy, check if the drug config exists
      if (action.type === 'buy') {
        const conn = connections.find(c => c.id === action.details.connection_id);
        if (conn) {
          const drugConfig = DRUGS[conn.drug_type as keyof typeof DRUGS];
          console.log(`   Drug config for ${conn.drug_type}: ${drugConfig ? 'EXISTS' : 'MISSING (!!)' }`);
          if (drugConfig) {
            console.log(`   Buy prices: ${JSON.stringify(drugConfig.buy_price)}`);
          }
        }
      }
    }

    // Clean up test player
    await execute('DELETE FROM player_spot_discovery WHERE player_id = ?', [playerId]);
    await execute('DELETE FROM drug_connections WHERE player_id = ?', [playerId]);
    await execute('DELETE FROM player_assets WHERE player_id = ?', [playerId]);
    await execute('DELETE FROM faction_standing WHERE player_id = ?', [playerId]);
    await execute('DELETE FROM players WHERE id = ?', [playerId]);
    console.log('   Cleaned up test player.');
  } catch (err: any) {
    console.error(`   FAILED: ${err.message}`);
    console.error(err.stack);
  }

  // 6. Check agent_state column type
  console.log('\n6. COLUMN INFO:');
  const colInfo = await query<{ COLUMN_NAME: string; DATA_TYPE: string; COLUMN_TYPE: string }>(
    `SELECT COLUMN_NAME, DATA_TYPE, COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agents' AND COLUMN_NAME = 'agent_state'`
  );
  for (const col of colInfo) {
    console.log(`   agents.agent_state: ${col.DATA_TYPE} (${col.COLUMN_TYPE})`);
  }

  console.log('\n═══ DIAGNOSTIC COMPLETE ═══');
  await closePool();
}

diagnose().catch(err => {
  console.error('Diagnostic failed:', err);
  process.exit(1);
});
