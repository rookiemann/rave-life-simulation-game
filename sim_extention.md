# Simulation Extension — Heroin & Crack Cocaine

## Overview

Adding two new drugs to the existing 8-drug lineup: **heroin** (two regional variants) and **crack cocaine** (a conversion product from existing cocaine supply). Both are historically critical to the 1995 drug landscape and their absence is the most conspicuous gap in the simulation's authenticity.

---

## Heroin

### Historical Context (1995 Era)

By 1995, the US heroin market was split between two distinct supply chains serving different regions with different products:

- **Colombian powder heroin** dominated the East Coast (60-75% market share). After the cocaine boom, Colombian traffickers diversified into heroin in the late '80s/early '90s. The Cali Cartel and successor organizations pushed unprecedented high-purity product.
- **Mexican black tar heroin** dominated the West Coast and was expanding into the Midwest. Produced in Sinaloa and Guerrero states, trafficked through existing Tijuana/Juarez corridors.
- **Southeast Asian "China White"** (Golden Triangle — Myanmar/Laos/Thailand) was the former dominant source but in steep decline by '95. Minor presence on the West Coast, losing ground fast.
- **Afghan heroin** was massive in production but went almost entirely to Europe in this era — not a US factor yet. (See European heroin routes section below.)

### European Heroin Routes (Afghan Supply — 1990s)

Afghan heroin dominated the European market through two primary overland corridors:

**The Balkan Route (primary — carried ~80% of Europe's heroin):**
Afghanistan → Iran → Turkey → **Istanbul** (major consolidation hub) → Bulgaria → **Belgrade/Serbia** → then branching:
- Northwest: → Austria/Hungary → **Munich/Frankfurt** (Germany hit first on overland route) → **Amsterdam/Rotterdam** (redistribution hub) → rest of Western Europe
- Southwest: → **Milan/Naples** (Italian organized crime) → **Marseille** → Iberian Peninsula
- West: → **Paris**, **London** (via Channel)

Note on direction: Frankfurt sits upstream of Amsterdam on the overland route. Amsterdam's hub role was redistribution — product arrived via Germany overland or Rotterdam's port, then Dutch networks distributed across Western Europe (UK, Scandinavia, France). Amsterdam's strength was Rotterdam port access, the Dutch tolerance policy (gedoogbeleid), and existing drug distribution infrastructure from the MDMA trade.

**The Northern Route:**
Afghanistan → Central Asian republics (Tajikistan, Uzbekistan) → Russia → **Moscow** → **Warsaw** → **Berlin** → Western Europe

**Key European Hub Cities:**

| City | Role | Notes |
|------|------|-------|
| **Istanbul** | Gateway to Europe | Almost all Afghan heroin passed through Turkey. Turkish trafficking organizations were the dominant middlemen throughout the 90s. |
| **Amsterdam** | Western Europe distribution hub | Already in game as MDMA source. Also a major heroin transit point — Dutch port infrastructure (Rotterdam) made it a natural distribution center. Dutch networks moved product across the continent. |
| **Frankfurt** | Germany's heroin capital | The Bahnhofsviertel (train station district) was an open drug market. Germany had the highest heroin consumption in Western Europe. |
| **London** | Largest single European market | British-Pakistani networks connected directly to Pakistani/Afghan supply chains, bypassing the Balkan route in some cases. |
| **Naples/Milan** | Italian organized crime hubs | Camorra ('Naples) and 'Ndrangheta (Calabria) ran heroin through Mediterranean shipping routes. Sicily's Cosa Nostra had been dominant in the '80s "Pizza Connection" era but was declining. |
| **Marseille** | Historic French hub | Dating back to the "French Connection" era (1960s-70s). Still active in the 90s with North African trafficking networks. |
| **Belgrade** | Balkan transit hub | Serbian organized crime profited enormously from the heroin trade during the Yugoslav Wars (1991-2001). War chaos made enforcement impossible. |
| **Moscow** | Northern route hub | Russian organized crime (Bratva) controlled the northern corridor. Heroin addiction exploded in Russia through the 90s. |

**Implications for the Game:**

- **Amsterdam already does double duty** — it's historically justified as both an MDMA production center AND a European heroin transit hub. If heroin is added, Amsterdam should have heroin supply available (Afghan-origin, arriving via Balkan route), not just MDMA.
- **Different product than US** — European heroin was almost entirely Afghan #3 (brown powder, "smoking heroin") or #4 (white powder, injectable). This is distinct from both Colombian powder and Mexican black tar in the US market. Players operating in Amsterdam would encounter a third heroin variant.

---

## Frankfurt — New Source City

### Why Add Frankfurt

Frankfurt serves three gameplay purposes that no existing city covers:

1. **European heroin source** — cheapest heroin in Western Europe, first major market on the Balkan route from Afghanistan/Turkey. Analogous to Medellin for cocaine.
2. **Lower-risk transit hub** — Amsterdam's Schiphol airport and postal services were heavily monitored by Dutch customs who knew their country was the global MDMA capital. A FedEx package from Amsterdam raised flags. Frankfurt airport (Rhein-Main, one of Europe's busiest) and postal services had far less drug-focused screening — packages looked like business correspondence from a financial center, not drug shipments. Flying out of Frankfurt with product was significantly less risky than from Amsterdam.
3. **Bidirectional trade corridor with Amsterdam** — creates a compelling two-way routing loop:
   - **MDMA flows Amsterdam → Frankfurt**: Buy pills cheap in Amsterdam, move them to Frankfurt for safer onward shipping to the US or sale in the German market
   - **Heroin flows Frankfurt → Amsterdam**: Buy heroin cheap in Frankfurt, move it to Amsterdam to sell at higher downstream prices or distribute into the wider European/transatlantic market

This gives players real routing strategy beyond "buy where cheap, sell where expensive." The Amsterdam-Frankfurt corridor rewards players who understand that transit risk matters as much as margin.

### Historical Profile

- **The Bahnhofsviertel** — Frankfurt's train station quarter was one of Europe's most notorious open drug markets in the 90s. Heroin, sex work, and street dealing all concentrated in a few blocks around Taunusstraße. Internationally infamous.
- **Turkish trafficking networks** — large Turkish diaspora community with direct connections back to Istanbul and the Balkan route. They controlled the wholesale heroin trade in Germany.
- **Financial center contrast** — Deutsche Börse, Bundesbank, major international banks. Bankers in suits walking past open heroin markets. Creates natural money laundering angles and a reason for clean cash infrastructure.
- **German harm reduction** — supervised injection sites and methadone programs were emerging in the 90s. Different law enforcement culture than the US war-on-drugs. More tolerant of use, still aggressive on trafficking.
- **Frankfurt airport (Rhein-Main)** — one of Europe's largest airports, massive international cargo hub. Business traffic made drug shipments less conspicuous. Less drug-specific screening than Schiphol.
- **Population**: ~650,000 (1995), but metro area ~5 million

### Frankfurt City Config

| Property | Value |
|----------|-------|
| Tier | source (for heroin) / medium (for other drugs) |
| Role | European heroin wholesale hub, low-risk transit point |
| Timezone | CET (UTC+1) |
| Cost of living (weekly) | $80-130 |
| Heat multiplier | 0.70 (German police focus on trafficking networks, not street-level; harm reduction culture reduces casual enforcement) |
| Primary drugs | Heroin (Afghan brown #3), MDMA (received from Amsterdam) |
| Secondary drugs | Cocaine (available but expensive — European markup), marijuana |

### Frankfurt Heroin Pricing

| Level | Afghan Heroin (Brown #3) |
|-------|-------------------------|
| Tier 1 (street buy) | $8-15/bag |
| Tier 2 | $5-10/bag |
| Tier 3 | $3-7/bag |
| Tier 4 | $2-5/bag |
| Tier 5 (wholesale) | $1-3/bag |
| Street sell price | $15-40/bag |
| Purity (typical) | 30-50% (often smoked on foil — "chasing the dragon") |

### Frankfurt Demand Pools (Daily Units)

| Drug | Daily Demand |
|------|-------------|
| Heroin (Afghan brown) | 6,000 |
| MDMA/Ecstasy | 2,000 |
| Cocaine | 1,500 |
| Marijuana | 3,000 |

### Amsterdam-Frankfurt Corridor Mechanics

**MDMA: Amsterdam → Frankfurt**
- Buy ecstasy in Amsterdam at source prices (~$0.75-7/pill depending on tier)
- Transport to Frankfurt (short trip — ~4h drive, ~1h flight)
- Sell in Frankfurt at markup OR use Frankfurt as shipping point:
  - Ship from Frankfurt to US cities with lower interception chance than from Amsterdam
  - Frankfurt postal/cargo interception rate should be significantly lower than Amsterdam's
  - Gameplay: player pays slightly more (travel cost + time) but gains safer transit

**Heroin: Frankfurt → Amsterdam**
- Buy heroin in Frankfurt at European source prices (~$1-15/bag depending on tier)
- Transport to Amsterdam (same short corridor)
- Sell in Amsterdam at downstream markup ($15-30/bag street)
- Amsterdam heroin sell prices should be ~1.5-2x Frankfurt buy prices
- Amsterdam demand: 3,000-5,000 bags/day (heroin was present but secondary to MDMA scene)

**Transit Risk Comparison:**
| Route | Interception Risk | Notes |
|-------|------------------|-------|
| Ship from Amsterdam (postal) | HIGH | Dutch customs specifically screened outbound packages for drugs |
| Ship from Frankfurt (postal) | MODERATE | Business hub, less drug-focused screening |
| Fly from Schiphol (Amsterdam) | HIGH | Profiling, dogs, known drug source |
| Fly from Rhein-Main (Frankfurt) | MODERATE | Business travelers, less drug profiling |
| Drive Amsterdam ↔ Frankfurt | LOW | ~4h, EU open borders (Schengen), minimal border checks by 1995 |

**Travel Times:**
| Method | Amsterdam → Frankfurt | Frankfurt → Amsterdam |
|--------|----------------------|----------------------|
| Drive | 4 hours | 4 hours |
| Flight | 1 hour | 1 hour |
| Train | 4 hours | 4 hours |

Note: Schengen Agreement (1995) meant minimal border checks between EU countries. Driving between Amsterdam and Frankfurt was essentially a domestic trip with no customs stops. This makes the corridor low-risk for personal transport but the real value is in using Frankfurt's less-scrutinized infrastructure for onward international shipping.

### Amsterdam Heroin Update (With Frankfurt Added)

With Frankfurt as the heroin source city, Amsterdam becomes a **downstream heroin market** — not a source. Amsterdam's heroin supply should come from Frankfurt (player-driven or NPC-driven trade), not from direct spawning.

**Amsterdam heroin sell prices (if player imports from Frankfurt):**
| Level | Price |
|-------|-------|
| Street sell | $25-50/bag |
| Wholesale to connections | $15-30/bag |

Amsterdam heroin demand: 3,000-5,000 bags/day (secondary market — heroin users existed but the city's identity was MDMA/cannabis)

### Why Heroin Matters for 1995

- "Heroin chic" era — fashion, music (Kurt Cobain died '94), Pulp Fiction ('94), Trainspotting ('96)
- Colombian high-purity product meant users could snort it, not just inject — opened new demographics
- Highest profit margins of any drug at street level
- Heaviest law enforcement attention and mandatory minimums
- The customer base is more dangerous and desperate than club drug buyers

### Source Cities (No New Cities Needed)

| Source | Entry Route | Key US Markets |
|--------|-----------|----------------|
| Colombian powder | Medellin -> Miami -> I-95 corridor | NYC, Chicago, Detroit |
| Mexican black tar | Tijuana -> Houston/LA -> Midwest | LA, Houston, Detroit, Chicago |

Both source cities already exist in the game. The interesting gameplay angle: East Coast and West Coast get different products at different price points and purities.

### Pricing Structure (1995 Actual)

| Level | Colombian Powder | Mexican Black Tar |
|-------|-----------------|-------------------|
| Source country (per kg) | $5,000-10,000 | $3,000-8,000 |
| US wholesale (per kg) | $50,000-90,000 | $15,000-40,000 |
| Street (per gram) | $100-250 | $50-150 |
| Single bag/hit (0.1g) | $10-25 | $5-15 |

### Proposed Game Config

**Unit**: bag (0.1g standardized dose)

**Buy prices (per bag, by tier):**
| Tier | Colombian Powder | Mexican Black Tar |
|------|-----------------|-------------------|
| Tier 1 (street) | $12-18 | $6-10 |
| Tier 2 | $8-14 | $4-8 |
| Tier 3 | $5-10 | $3-6 |
| Tier 4 | $3-7 | $2-4 |
| Tier 5 (source) | $1-3 | $0.50-2 |

**Sell prices (street, per bag):**
| City | Colombian Powder | Mexican Black Tar |
|------|-----------------|-------------------|
| New York | $20-30 | $15-20 |
| Miami | $15-25 | $12-18 |
| Chicago | $18-28 | $10-18 |
| Detroit | $20-35 | $12-22 |
| Los Angeles | $15-22 | $8-15 |
| Houston | $15-25 | $8-14 |

**Risk level**: highest (matches or exceeds cocaine)

**Drug sell heat multiplier**: 3.0x (higher than cocaine's 2.5x)

**Source city buy coefficients**:
- Medellin heroin_powder: 0.35x (cheap at source)
- Tijuana heroin_tar: 0.40x

### Demand Pools (Estimated Daily Units Per City)

| City | Heroin Powder | Heroin Black Tar |
|------|--------------|------------------|
| New York | 12,000 | 2,000 |
| Miami | 6,000 | 1,000 |
| Chicago | 5,000 | 4,000 |
| Los Angeles | 2,000 | 8,000 |
| Houston | 1,500 | 5,000 |
| Detroit | 4,000 | 3,000 |
| Amsterdam | 500 | 0 |
| Medellin | 200 | 0 |
| Tijuana | 0 | 500 |

Note: Chicago and Detroit sit at the crossover point where both variants have significant demand. This creates interesting trading dynamics.

### Heroin-Specific Mechanics

- **Purity matters more** — heroin purity directly affects street price and customer loyalty. Colombian powder arrives at 60-90% purity, Mexican tar at 25-50%. Cutting it increases volume but risks overdose deaths (which generates massive heat).
- **Customer addiction** — heroin customers are the most reliable repeat buyers but also the most desperate. Higher robbery/violence risk from customer base.
- **Overdose events** — selling high-purity product generates occasional overdose events. Each overdose = major heat spike. Creates a risk/reward tension around purity.
- **Needle exchange / safe use angle** — could reduce overdose heat at cost of social reputation.
- **Federal attention** — heroin dealing at scale triggers DEA/federal task force attention faster than other drugs.

---

## Crack Cocaine

### Historical Context (1995 Era)

The crack epidemic peaked in the late '80s / early '90s but was still devastating inner-city communities in 1995. Crack is not a separate drug — it's freebase cocaine, cooked from powder cocaine with baking soda and water.

Key facts:
- The crack epidemic was the defining drug crisis of the era alongside heroin
- Crack markets operated on corners, in trap houses — very different distribution model from club drugs
- The 100:1 sentencing disparity (5g crack = 5 years mandatory minimum vs 500g powder cocaine for same sentence) was one of the most racially unjust drug policies in US history
- Crack was cheap per hit ($5-20) but extremely addictive, creating high-volume repeat customers
- Violence associated with crack trade was extreme — turf wars, armed corner crews

### Conversion Mechanic (Not a Supply Chain)

Crack is produced FROM cocaine the player already has. This makes it unique among the game's drugs — it's a **processing/conversion step**, not a separate sourcing chain.

**Conversion:**
- 1g powder cocaine -> ~0.8-0.9g crack rocks
- Requires: a safe location (stash house, trap house, or venue back room), basic supplies (baking soda, heat source)
- Cooking time: minimal (could be 1-2 ticks)
- No special skill required (unlike GHB/ketamine production)

### Pricing Structure (1995 Actual)

| Unit | Price |
|------|-------|
| Single rock ($5 rock) | $5 |
| Dime ($10 rock, ~0.1-0.2g) | $10 |
| Twenty ($20 rock, ~0.2-0.3g) | $20 |
| Eight-ball (3.5g, wholesale) | $100-150 |
| Ounce (28g, wholesale) | $500-800 |

For context: 1g of powder cocaine ($60-150 street buy) converts to crack worth $80-250 in $5-20 rock sales. The margin is significant but the transaction volume and heat are extreme.

### Proposed Game Config

**Unit**: rock (standardized ~0.2g)

**No buy price** — crack is manufactured from cocaine inventory.

**Conversion rate**: 1g cocaine -> 4-5 rocks (at ~0.2g each, accounting for baking soda weight gain offset by process loss)

**Sell prices (per rock):**
| City | Price Range |
|------|------------|
| New York | $8-20 |
| Miami | $8-18 |
| Chicago | $8-20 |
| Detroit | $10-25 |
| Los Angeles | $5-15 |
| Houston | $8-18 |

Source cities (Amsterdam, Medellin, Tijuana): minimal/no crack market.

**Risk level**: highest

**Drug sell heat multiplier**: 3.5x (highest in game — crack drew the most law enforcement attention of any drug in the 90s)

### Demand Pools (Estimated Daily Rocks Per City)

| City | Daily Demand |
|------|-------------|
| New York | 20,000 |
| Miami | 12,000 |
| Chicago | 15,000 |
| Los Angeles | 18,000 |
| Houston | 8,000 |
| Detroit | 10,000 |

Crack demand is enormous in volume but tiny per transaction.

### Crack-Specific Mechanics

- **Conversion, not sourcing** — player buys cocaine, cooks it into crack. Creates interesting economic decision: sell powder at moderate margin with less heat, or cook and sell crack at high margin with extreme heat?
- **Volume game** — crack is sold in tiny $5-20 units. Daily unit count is massive compared to other drugs. This means more transactions per day = more heat events per day.
- **Corner/trap house model** — crack isn't sold at clubs or venues. Needs corner spots or trap houses. Could introduce a new spot type or repurpose existing spot mechanics.
- **Crew dependency** — running crack operations practically requires crew (runners, lookouts, muscle). Solo crack dealing is extremely dangerous. This drives the crew system harder than other drugs.
- **Extreme heat generation** — crack operations draw law enforcement faster than anything else. The 3.5x heat multiplier reflects that police specifically targeted crack in the 90s.
- **Turf wars** — crack territory is fiercely defended. Selling crack in another dealer's territory should have high conflict probability.
- **100:1 sentencing** — if caught with crack, sentences are dramatically harsher than powder cocaine. 5g crack = same sentence as 500g powder. This should be reflected in the prison/sentencing system.
- **Customer base** — crack customers are extremely addicted, buy frequently, but are also desperate. High robbery risk FROM customers, high snitch risk (users get flipped by cops easily).
- **No crack in source cities** — crack is a US/demand-city phenomenon. Source cities have no crack market.

---

## Implementation Considerations

### What Needs to Change

1. **config/drugs.ts** — Add heroin (two variants or single drug with regional purity) and crack entries with full pricing, demand, heat multipliers
2. **config/economy.ts** — Add demand pools, supply injection for heroin from source cities, sell volume limits. Crack needs conversion mechanic constants.
3. **config/cities.ts** — Update city drug mixes. Chicago/Detroit become crossover markets for heroin variants. All US cities get crack demand.
4. **config/law.ts** — Crack sentencing (100:1 disparity). Heroin federal mandatory minimums. Overdose heat events.
5. **db/schema.sql** — Drug type enums need updating. Possibly new table or fields for conversion/cooking.
6. **db/seed.ts + city seeds** — Heroin suppliers in Medellin (powder) and Tijuana (tar). No crack suppliers needed (conversion).
7. **config/agents.ts** — New dealer personas focused on heroin and crack. Different personality types (corner boys, trap house operators, heroin middlemen).
8. **engine/economy-tick** — Crack conversion logic. Heroin regional supply routing.
9. **Spot system** — Corner spots / trap houses for crack distribution (different from club/venue model).
10. **sim/narrative-prompt.ts** — LLM prompts need to understand heroin and crack contexts.

### Design Questions to Resolve

- **One heroin drug or two?** Colombian powder and Mexican black tar could be a single "heroin" drug with a purity/variant property, or two distinct drug types. Two types is more historically accurate but increases complexity. Single type with regional pricing may be simpler.
- **Crack as separate drug or cocaine sub-action?** Does crack appear in the drug inventory as its own type, or is "cook crack" an action that converts cocaine into a higher-heat, higher-margin sell mode?
- **Corner/trap house spots** — New spot type needed? Or can existing spot mechanics handle crack distribution?
- **Overdose events** — How punishing? Overdoses generate heat but also narrative. Could be a defining tension of heroin dealing.
- **Crack crew** — Should crack require minimum crew size to sell? Solo crack dealing was rare and extremely dangerous IRL.

---

## Research Accuracy Assessment

### What's Well-Established
- Source regions and trade routes are historically documented
- Pricing ranges come from DEA, ONDCP, and RAND Corporation data
- The Colombian high-purity revolution is well-documented
- Crack conversion chemistry is simple and well-known
- 100:1 sentencing disparity is historical fact (changed to 18:1 in 2010)
- Regional heroin variant distribution (powder East Coast, tar West Coast) is well-documented

### What Needs More Research
- Exact demand volumes for heroin in each city (1995 specific)
- Interaction between heroin and existing drug markets (did heroin customers also buy cocaine? Yes — speedballing was common)
- Crack market economics at scale (how many rocks per day could a single corner crew move?)
- Overdose rates and their actual impact on dealer heat/attention
- Specific 1995 heroin mandatory minimum sentences by state vs federal
