# Sim Deep Audit — Day 11 of 90 (Run 3)
**Date:** 2026-04-05
**Players:** 96 active, 0 dead, 0 jailed
**LLM Calls:** 16,366 | Median Latency: 4.6s | Log Lines: 70K

---

## CRITICAL ISSUES

### 1. $1.52M Cash Missing — 63% of Starting Capital Unaccounted

| Item | Amount |
|------|--------|
| Starting cash (96 players x $25,000) | $2,400,000 |
| Current player cash | $223,084.41 |
| Cash disappeared | $2,176,915.59 |

**Logged Outflows:**

| Sink | Amount |
|------|--------|
| Drug purchases (buys) | $218,552.35 |
| Vehicle purchases | $665,809.00 |
| Status item purchases | $40,247.00 |
| Hotel prepaid balances | $2,605.00 |
| Shipping costs | $3,027.00 |
| Drug sell revenue (returned) | +$273,844.86 |
| **Total accounted** | **$656,395.49** |
| **Unaccounted gap** | **$1,520,520.10** |

**Suspected unlogged sinks:**
- Crew salaries (74 active crew, paid over time — no salary log found)
- Travel costs (848 trips logged as events, no cost column in transaction_log)
- Robbery losses (65 housing robberies + 37 street robberies = 102 events)
- Lifestyle/rent expenses (81 crash_pad + 15 studio, weekly costs $15-80)
- WU laundering fees (189 launder.wu events but 0 wu_transfers records)
- Shipment interceptions (13 intercepted shipments — cargo + cash lost)
- Bribe costs, food costs, other event-driven deductions

**Impact:** The economy is hemorrhaging through invisible drains. Players can't build wealth because money disappears faster than they can earn it. 61% of players are under $1K cash at Day 11.

**Fix needed:** Either log all cash deductions to transaction_log with new action types, or create a separate cash_flow_log table. Need to identify which sinks are largest and whether the drain rate is intentional.

---

### 2. 5 of 8 Drugs Completely Dead

**Active drugs (3):**

| Drug | Transactions | Inventory | Connections | Players |
|------|-------------|-----------|-------------|---------|
| ecstasy | 204 | 7,745 units | 216 | 54 |
| cocaine | 118 | 947 units | 137 | 22 |
| marijuana | 125 | 126 units | 91 | 20 |

**Dead drugs (5):**
- GHB: 0 transactions, 0 inventory, 0 connections
- Ketamine: 0 transactions, 0 inventory, 0 connections
- Benzos: 0 transactions, 0 inventory, 0 connections
- Steroids: 0 transactions, 0 inventory, 0 connections
- Rohypnol: 0 transactions, 0 inventory, 0 connections

**Root cause:** `MAJOR_DRUGS = ['cocaine', 'ecstasy', 'marijuana']` in config. The AI decision system only assigns players these 3 drugs. The 5 dead drugs have:
- Zero supply in all 9 cities
- Price modifier stuck at 1.3x default everywhere
- No buy coefficients defined (CITY_BUY_COEFFICIENT only covers major 3)
- No city drug mix allocation (CITY_DRUG_MIX only covers major 3)
- No AI agent ever selects them as drug_focus

**Impact:** The drug variety system is cosmetic. 62.5% of the drug economy doesn't exist. All the balance work on GHB/ketamine/benzos/steroids/rohypnol pricing, heat multipliers, and production recipes is wasted.

**Fix needed:** Either expand MAJOR_DRUGS and create buy coefficients / city drug mix for all 8 drugs, or remove the 5 dead drugs from the codebase to avoid false complexity.

---

### 3. 92.7% of Agent Memories Are Bare Numbers (Useless)

**Total agent_memories:** 2,043
**Truncated (under 20 chars):** 1,893 (92.7%)

**Content breakdown:**

| Content | Count |
|---------|-------|
| "1" | 1,064 |
| "2" | 382 |
| "4" | 248 |
| "3" | 128 |
| "6" | 42 |
| "5" | 21 |
| "[narrative] ..." | 8 |

All of these are `agent_decision` event types. The LLM returns a numeric choice ID for agent decisions, and the system stores that raw number as the memory content instead of a descriptive narrative.

**Impact:** Agent memory recall is broken for 92.7% of stored memories. When an agent tries to remember what it decided, it gets "1" or "4" — no semantic value. This means:
- Agent decision quality degrades over time (can't learn from past decisions)
- Memory-based reasoning is nearly non-functional for agents
- The embedding system (even if enabled) would compute meaningless vectors

**Fix needed:** The agent decision pipeline needs to store the full decision context (what action, why, what happened) instead of just the numeric choice index.

---

### 4. 92% of Transactions at Tier 1 — Progression Not Translating to Commerce

**Transaction tier distribution:**

| Tier | Transactions | % |
|------|-------------|---|
| 1 | 413 | 92.4% |
| 2 | 18 | 4.0% |
| 3 | 15 | 3.4% |
| 4 | 1 | 0.2% |
| 5 | 0 | 0% |

**Connection tier distribution (separate from transactions):**

| Tier | Active Connections |
|------|-------------------|
| 1 | 273 (61.5%) |
| 2 | 104 (23.4%) |
| 3 | 52 (11.7%) |
| 4 | 15 (3.4%) |
| 5 | 0 |

Connections exist at T2-T4 but players are not buying from them. 23% of connections are T2 but only 4% of transactions are T2. Either:
- The LLM is always choosing T1 connections for buys (price not differentiated enough)
- The action system defaults to lowest-tier connection
- Higher-tier connections have cooldowns or other barriers

**Impact:** The entire tier progression system — which unlocks better prices and larger quantities — is functionally unused. Players grind T1 forever despite having access to higher tiers.

**Fix needed:** Audit the buy action's connection selection logic. The LLM prompt may not be presenting higher-tier options, or the decision context may not show the price advantage of buying from higher tiers.

---

## MODERATE ISSUES

### 5. One Player Has 40 Drug Connections (Avg is 4.63)

One player has accumulated 40 active drug connections while the average is 4.63. This is 8.6x the average and suggests a connection accumulation bug — possibly from explore/approach actions creating unlimited new connections without a cap.

**Fix needed:** Investigate which player this is and why they accumulated so many. Consider adding a per-player connection cap or making new connections harder to form when you already have many.

---

### 6. Duplicate AI Dealer Names

| Name | Count | Cities |
|------|-------|--------|
| Shadow | 3 | miami (x2), amsterdam |
| Lucky | 3 | houston, medellin, new_york |
| Ace | 2 | amsterdam, medellin |

Two "Shadow" players are both in Miami — same name, same city. If any game logic uses street_name for display or identification within a city, this causes confusion for both the LLM and the player.

**Fix needed:** Add uniqueness constraint to the name pool, at minimum per-city. Ideally globally unique.

---

### 7. 19 Cops with NULL City

19 cop agents have no city assignment. These appear to be federal/SA-prefix agents. Without a city, they may not be able to:
- Patrol any location
- Build cases against players in any city
- Participate in the law enforcement loop

Additionally, 15 companions and 6 family agents have NULL city.

**Fix needed:** Verify federal cops are intended to be city-less (roaming). If so, the cop tick code needs to handle NULL city gracefully. If not, assign them to cities during seeding.

---

### 8. 61% of Players Under $1K Cash

**Cash distribution at Day 11:**

| Bracket | Players |
|---------|---------|
| $0 - $100 | 8 |
| $100 - $1,000 | 51 |
| $1,000 - $5,000 | 23 |
| $5,000 - $10,000 | 9 |
| $10,000+ | 5 |

59 of 96 players (61%) have less than $1,000. 8 players have under $100. The richest player has $25,188 (barely touched starting cash).

**Cash per city:**

| City | Players | Avg Cash | Total Cash |
|------|---------|----------|------------|
| detroit | 9 | $3,922 | $35,296 |
| new_york | 14 | $3,639 | $50,953 |
| chicago | 13 | $3,439 | $44,707 |
| houston | 12 | $2,709 | $32,507 |
| los_angeles | 5 | $2,204 | $11,019 |
| miami | 14 | $1,687 | $23,619 |
| medellin | 11 | $1,021 | $11,235 |
| amsterdam | 16 | $821 | $13,141 |
| tijuana | 2 | $303 | $606 |

Source cities (medellin, amsterdam, tijuana) have the poorest players — they traveled to buy cheap but can't sell there.

**Related to Issue #1** — the invisible cash drains are accelerating poverty faster than the economy can support.

---

### 9. Sell Heat Range Suspiciously Narrow

| Action | Min Heat | Max Heat | Avg Heat |
|--------|----------|----------|----------|
| buy | 0.008 | 5.000 | 0.524 |
| sell | 0.513 | 0.806 | 0.623 |

Buy heat has a wide range (0.008 to 5.0) — properly scaling with quantity/drug type. But sell heat is clustered between 0.513 and 0.806 regardless of:
- Quantity sold (1 unit vs 100 units)
- Drug type (marijuana vs cocaine)
- City (safe vs dangerous)

**Formula check needed:** `SELL_HEAT_BASE: 0.50` + `SELL_HEAT_FACTOR: 0.005` × quantity. For 100 units: 0.50 + 0.50 = 1.0. But max recorded is only 0.806, suggesting most sells are small quantities (< 60 units), OR the DRUG_SELL_HEAT_MULT is not being applied.

**Impact:** If sell heat doesn't scale with volume, high-volume dealers don't face proportionally more risk, breaking the risk/reward curve.

---

### 10. 140 Zero-Quantity Inventory Rows

140 rows in player_inventory have quantity = 0. These are stale entries from fully sold-out inventory that should have been deleted.

**Impact:** Minor — clutters queries and wastes storage. No gameplay impact.

**Fix needed:** Add `DELETE FROM player_inventory WHERE quantity = 0` cleanup to the sell action, or add a periodic cleanup to the tick loop.

---

### 11. 48 Real Estate Assets at $0 Purchase Price

48 real_estate entries in player_assets have purchase_price = 0. Either:
- Real estate is granted for free (e.g., crash_pad starting property)
- The purchase_price field is not being populated on acquisition

**Impact:** Asset value tracking is incorrect. Net worth calculations will undercount.

**Fix needed:** Check the property acquisition code path — verify whether purchase_price is being set.

---

## ADDITIONAL FINDINGS

### Heat Distribution (Healthy)

| Bracket | Count |
|---------|-------|
| 0-9 | 25 |
| 10-19 | 18 |
| 20-29 | 18 |
| 30-39 | 15 |
| 40-49 | 7 |
| 50-59 | 11 |
| 60-69 | 1 |
| 70-79 | 1 |

Nobody above 79. Good distribution — the arrest gateway at 85+ hasn't triggered yet, which is correct for Day 11.

### Cop Case Building (Slow but Expected)

| Case Strength | Cops |
|---------------|------|
| 0-9 | 168 |
| 10-19 | 10 |
| 20-29 | 1 |
| 30+ | 0 |

52 cops have active case targets. Case strength is building slowly. No warrants yet (threshold = 75). This is expected at Day 11 — the config targets first arrests around Day 60.

### Player City Heat (by city)

| City | Avg Heat | Max Heat | Players w/ Heat |
|------|----------|----------|-----------------|
| Houston | 25.9 | 58.9 | 20 |
| New York | 25.4 | 71.2 | 55 |
| Los Angeles | 25.0 | 57.8 | 16 |
| Medellin | 20.7 | 57.9 | 25 |
| Chicago | 18.9 | 54.3 | 37 |
| Miami | 16.3 | 60.4 | 36 |
| Amsterdam | 15.1 | 38.2 | 48 |
| Detroit | 12.2 | 31.5 | 19 |
| Tijuana | 8.7 | 24.2 | 15 |

New York has the highest max heat (71.2) — one player is getting close to the danger zone.

### Inventory Hoarding

| Player | Drug | Quantity | Buy Price/Unit |
|--------|------|----------|---------------|
| Herb | ecstasy | 1,940 | $2.02 |
| Sully The Freeze Caliente | ecstasy | 1,880 | $2.02 |
| Trey The Volatile Lightning | ecstasy | 1,666 | $2.77 |
| Molly | ecstasy | 1,527 | $2.79 |
| Shorty The Fuse Kowalski | cocaine | 895 | $7.86 |

Top hoarders all bought ecstasy at $2-3/unit (source city prices). They're sitting on massive inventory but selling slowly (street cap 100/day). Note: Dre has 50 cocaine at $0.00 buy price — possibly from production or a data issue.

### Drug Margins (Healthy)

| Drug | Avg Buy | Avg Sell | Margin |
|------|---------|----------|--------|
| ecstasy | $4.09 | $18.87 | +361% |
| cocaine | $20.00 | $69.06 | +245% |
| marijuana | $66.23 | $118.37 | +79% |

All 3 active drugs are profitable. Margins look reasonable for a buy-low-sell-high game.

### Lifestyle Distribution

| Tier | Count |
|------|-------|
| crash_pad | 81 (84%) |
| studio | 15 (16%) |

84% still at lowest lifestyle. Only 15 upgraded to studio. No apartment, condo, or penthouse yet.

### Drug Focus Distribution

| Drug | Players |
|------|---------|
| ecstasy | 54 (56%) |
| cocaine | 22 (23%) |
| marijuana | 20 (21%) |

Ecstasy dominates — likely because it has the highest margin (361%) and cheapest buy price.

### Connection Memory Events

| Type | Count |
|------|-------|
| formation | 616 |
| good_deal | 393 |
| first_contact | 266 |
| reputation_boost | 5 |
| bad_deal | 2 |

Good deal memories dominating — healthy sign. Only 2 bad deals recorded.

### Unified Connections

| Type | Count |
|------|-------|
| girlfriend | 625 (58%) |
| supplier | 328 (30.5%) |
| crew | 116 (10.8%) |
| lawyer | 7 (0.7%) |

625 girlfriend connections seems disproportionately high at 58% of all unified connections. All 1,076 unified connections are status "active" — zero burned/broken. No churn whatsoever in the unified connection table.

### Formation Types

| Type | Count |
|------|-------|
| proximity | 882 (82%) |
| registration | 189 (18%) |
| reputation | 5 (0.5%) |

Proximity dominates. Reputation-based connections are nearly nonexistent (5 total).

### Event Log Top 20

| Event | Count |
|-------|-------|
| connection.formed | 887 |
| travel.arrival | 778 |
| travel.departure | 468 |
| transaction.routine | 449 |
| launder.wu | 189 |
| shipment.arrival | 91 |
| connection.bridged | 90 |
| crew.hired | 74 |
| housing.robbery | 65 |
| transfer.cash | 53 |
| source_city.customs_clean | 47 |
| robbery.street | 37 |
| city.event.started | 20 |
| housing.attack | 15 |
| snitch.detected | 14 |
| shipment.intercepted | 13 |
| cop.interest | 9 |
| supply.disrupted | 3 |

---

## CLEAN (No Issues Found)

- Zero negative cash anywhere (players, agents, transactions)
- Zero out-of-bounds heat (all 0-79 range)
- Zero NULL values in critical fields (street_name, drug_focus, city for alive players)
- Transaction logs cross-check perfectly (sell log matches spot_sales_log: $273,844.86)
- Zero orphaned connections or inventory
- All 9 cities populated with players and agents
- All tiers 1-4 present in drug connections
- Crew loyalty healthy (42-66 range)
- No data corruption or truncated player data detected
- Market price modifiers within bounds (1.0-1.3)
- Zero negative supply or demand in market state

---

## PRIORITY FIX ORDER

1. **Agent memory content** — storing useless numbers kills agent reasoning quality
2. **Cash tracking / drain rate** — $1.52M unaccounted, economy bleeding out
3. **Dead drugs** — 5 of 8 drugs don't exist in gameplay
4. **Tier transaction usage** — players have T2-T4 connections but don't use them
5. **Sell heat scaling** — verify formula applies drug multipliers and quantity properly
6. **Connection accumulation cap** — prevent 40-connection outliers
7. **Duplicate AI names** — add uniqueness constraint
8. **Zero-quantity inventory cleanup** — minor housekeeping
