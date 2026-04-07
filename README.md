# RAVE LIFE

**A 90s drug empire simulation powered by local LLM inference.**

Build a narcotics empire from the streets up. Buy low in source cities, sell high in demand hubs, dodge cops, bribe officials, hire crew, order hits, run venues, romance girlfriends, survive prison — all against 96 AI opponents making their own LLM-driven decisions on your GPU. No cloud. No API keys. No internet required.

Set in the 1990s rave and club scene. Eight drugs. Nine cities across three continents. Five dealer tiers from street-level to cartel kingpin. Every character in the world is an autonomous AI agent. The number of agents is fully scalable — the only limit is your hardware. Tested and validated with Qwen 3.5-9B on a single consumer GPU.

---

## What Makes This Different

### Every Opponent Has a Mind

Each AI dealer gets a full personality profile — 11 traits (bravery, greed, cunning, loyalty, paranoia, violence, charisma, ambition, temperance, humor, love for travel), procedurally generated backgrounds, strategic archetypes, and ambitions. They don't follow scripts. They make LLM-inferred decisions based on their personality, their situation, their relationships, and their goals.

A paranoid dealer with high cunning and low trust? They'll avoid risky buys, stick to safe cities, and snitch on rivals when cornered. A brave, greedy risk-taker? They'll push into source cities early, buy in bulk, and fight back when robbed. The LLM reads their personality as narrative prose and picks from contextually valid actions — producing emergent behavior that feels alive.

### Hybrid AI Decision Pipeline

```
  Rule Engine          Narrative Builder          LLM              Executor
 ┌──────────┐      ┌──────────────────┐    ┌──────────┐    ┌──────────────┐
 │ Filter    │      │ Scene + status   │    │ "Pick a  │    │ Execute      │
 │ 40+ tools │─────>│ Personality      │───>│  number" │───>│ action       │
 │ to valid  │      │ Threats + opps   │    │          │    │ against DB   │
 │ actions   │      │ Memories         │    │ Output:  │    │              │
 │           │      │ Consequences     │    │ "5"      │    │ Update world │
 └──────────┘      └──────────────────┘    └──────────┘    └──────────────┘
```

The LLM outputs a single number. All the intelligence is in the input: rich narrative context, consequence previews, personality-driven framing. The rule engine ensures only valid actions are offered. The executor handles all game logic. This keeps inference fast (16 max tokens) while decisions remain contextually deep.

### The Drug Economy

Eight drugs with historically researched 1990s pricing:

| Drug | Unit | Street Price | Source | Risk |
|------|------|-------------|--------|------|
| **Ecstasy** | pill | $10-40 | Amsterdam | Low |
| **Cocaine** | gram | $60-150 | Colombia/Medellin | Highest |
| **Marijuana** | ounce | $100-280 | Mexico/NorCal | Lowest |
| **GHB** | dose | $5-20 | Home-brewed | Low |
| **Ketamine** | dose | $20-50 | Vet diversion | Low |
| **Benzos** | pill | $5-20 | Tijuana pharmacies | Lowest |
| **Steroids** | vial | $30-100 | Tijuana/home synth | Low |
| **Rohypnol** | pill | $5-25 | Colombian smuggling | Low |

Prices vary by city. Buy ecstasy at source in Amsterdam for $0.75/pill (tier 5), sell in New York clubs for $40. But you need to get it there — through customs, past cops, across borders. Every step adds risk, cost, and heat.

### Nine Cities, Three Continents

**US Demand Hubs** — where the money is:
- **New York** — highest retail prices, Wall Street benzo culture, premium everything
- **Chicago** — warehouse raves, Midwest distribution hub
- **Detroit** — birthplace of techno, blue-collar gym culture, end of supply chain

**US Transit Hubs** — entry points and corridors:
- **Miami** — Caribbean cocaine route, Spring Break party drugs, rohypnol hotspot
- **Houston** — I-10/I-35 corridor, Mexican weed gateway, gym steroid demand
- **Los Angeles** — rave capital '91-96, Gold's Gym Venice, benzo party scene

**International Source Cities** — where the product originates:
- **Amsterdam** — ecstasy labs, hash cafes, European gateway
- **Medellin** — cocaine at farm-gate prices, cartel territory
- **Tijuana** — pharmacy pills OTC, marijuana by the ton, border crossing

Players start in US cities. International travel requires a passport (costs money, takes time). Source cities have dirt-cheap supply but cartel presence and foreign law enforcement.

### Five Dealer Tiers

| Tier | Title | Min Order | Capabilities |
|------|-------|-----------|-------------|
| 1 | Street Dealer | 25 pills | Buy/sell, basic dealing |
| 2 | Mid-Level | 500 units | Hire crew, expand territory, basic stash |
| 3 | Distributor | 2,000 units | Run venues, production, hire hitmen |
| 4 | Wholesaler | 5,000 units | Source city access, cartel deals, lawyers |
| 5 | Kingpin | 10,000+ units | Full empire, delegate operations, endgame content |

Tier progression unlocks new actions, larger orders, better prices, and more dangerous opponents.

### The Law

- **Street cops** — patrol cities, random busts based on heat level
- **Detectives** — build cases over time, connect evidence
- **DEA** — federal task forces targeting high-tier dealers
- **IRS** — financial investigations tracking unexplained wealth
- **Probation officers** — monitor released offenders, random drug tests
- **Informants** — turned dealers feeding intel to law enforcement

Heat accumulates from dealing, travel, violence, and conspicuous spending. Lawyers reduce sentences. Bail gets you out. Bribes make problems disappear — sometimes.

### Prison System

Getting caught isn't game over — it's a different game. A full **prison sub-simulation** runs inside the main sim:

- Buy protection from gangs
- Make connections for post-release deals
- Earn good time for early release
- Navigate yard politics
- Keep your outside empire running through crew delegation

### Companions, Crew & Girlfriends

- **Crew members** — hire muscle, drivers, lookouts. They take a cut, build loyalty, and sometimes betray you.
- **Companions** — AI-driven allies who travel with you, run missions, provide intel. Each with their own LLM-driven personality.
- **Girlfriends** — relationship system with fondness tiers, danger events, upgrade paths. They have their own AI decisions.
- **Hitmen** — order hits on rivals, witnesses, or snitches. Success isn't guaranteed.
- **Lawyers** — reduce sentences, fight cases, post bail. Quality scales with price.

### Crime Networks & Cartels

- **Territory system** — spots have reputation, are contested between dealers
- **Crime organizations** — cartels demand tribute, send enforcers, wage wars
- **Bounty system** — put prices on rivals' heads
- **Snitch detection** — find and deal with informants before they burn you
- **Witness elimination** — bribe, intimidate, or remove witnesses before trial

### The Endgame

High-tier dealers face escalating pressure:
- **Federal task forces** coordinate DEA + local law enforcement
- **Cartel tribute demands** — pay up or face enforcers
- **Financial investigations** — IRS follows the money
- **Cartel wars** — territorial conflicts between competing organizations

### Lineage System

When a dealer dies or gets life in prison, the simulation doesn't just respawn a clone. The **lineage system** creates successors who inherit partial traits, connections, and territory from their predecessor — creating multi-generational crime dynasties with emergent history.

---

## Getting Started

### Prerequisites

- **Node.js** 20+ and npm
- **A CUDA-capable GPU** (8GB+ VRAM recommended, 12GB+ ideal)
- **A GGUF model** — tested with [Qwen 3.5-9B Q4_K_M](https://huggingface.co/bartowski/Qwen_Qwen3.5-9B-GGUF) (~5.5 GB)

### 1. Clone

```bash
git clone --recurse-submodules https://github.com/rookiemann/rave-life-simulation-game.git
cd rave-life-simulation-game
```

### 2. Build llama.cpp

```bash
cd llama.cpp-tq
cmake -B build -G "Visual Studio 17 2022" -DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES="86;89" -DBUILD_SHARED_LIBS=OFF
cmake --build build --config Release -j
cd ..
```

> **Linux/Mac**: Adjust the cmake generator. See [llama.cpp build docs](https://github.com/ggml-org/llama.cpp#build).

### 3. Download a Model

```bash
mkdir -p models/qwen35-9b
# Download from HuggingFace:
# https://huggingface.co/bartowski/Qwen_Qwen3.5-9B-GGUF
# Place the .gguf file in models/qwen35-9b/
```

### 4. Start the LLM Server

```bash
./llama.cpp-tq/build/bin/Release/llama-server \
  --model models/qwen35-9b/Qwen_Qwen3.5-9B-Q4_K_M.gguf \
  --host 127.0.0.1 --port 8080 \
  --ctx-size 4096 --parallel 20 \
  --n-gpu-layers 999 \
  --flash-attn on \
  --cache-type-k q8_0 --cache-type-v q8_0 \
  --reasoning off
```

Or on Windows: `launch-model.bat`

### 5. Install & Seed

```bash
cd engine
npm install
cp .env.example .env  # Edit if needed
npx tsx src/db/seed.ts
```

### 6. Run the Simulation

```bash
# Full 90-day sim with LLM-driven AI dealers
npx tsx src/sim/index.ts --realistic --days=90 --log=events

# Quick 3-day test without LLM (rule-based fallback)
npx tsx src/sim/index.ts --realistic --no-llm --days=3 --log=events

# Resume from checkpoint
npx tsx src/sim/index.ts --realistic --resume --days=90

# Prison sub-simulation
npx tsx src/sim/index.ts --prison --days=30
```

---

## Scalability

The agent count is fully scalable. There is no hardcoded cap. More VRAM = more parallel inference slots = more AI dealers.

| GPU | VRAM | `--parallel` | Estimated Agents |
|-----|------|-------------|-----------------|
| RTX 3060 | 12 GB | 10-15 | 30-50 |
| RTX 3090 | 24 GB | 20-30 | 60-100+ |
| RTX 4090 | 24 GB | 25-40 | 80-150+ |

The engine batches LLM calls via `Promise.allSettled` for maximum GPU utilization.

---

## Project Structure

```
rave-life-simulation-game/
├── engine/                      # TypeScript simulation engine (~100K lines)
│   ├── src/
│   │   ├── brain/               # Persona engine, planning, lineage, spawning
│   │   ├── config/              # Game balance: drugs, cities, economy, law, travel...
│   │   ├── db/                  # SQLite schema, models, queries, city seeds
│   │   ├── engine/              # Core systems: territory, rings, combat, skills...
│   │   ├── handlers/            # 40+ tick handlers (cops, economy, prison, death...)
│   │   ├── nudge/               # AI nudge system (self-nudge, companion, planning)
│   │   ├── prison-sim/          # Full prison sub-simulation
│   │   ├── runtime/             # LLM client, server manager, types
│   │   ├── services/            # Memory, embeddings, news generation
│   │   ├── sim/                 # Simulation harness, checkpoints, AI strategies
│   │   ├── tools/               # Agent action definitions (40+ tool types)
│   │   └── utils/               # Formatting helpers
│   ├── sql/                     # Database schema
│   └── package.json
├── game/                        # C++ native game client (WIP — Steam target)
│   ├── src/main.cpp             # WebView2 window + llama-server launcher
│   ├── ui/                      # HTML/CSS/JS game board
│   └── CMakeLists.txt
├── llama.cpp/                   # Git submodule — upstream llama.cpp
├── llama.cpp-tq/                # TurboQuant fork (turbo3 KV cache)
├── models/                      # GGUF model files (gitignored)
├── scripts/                     # Build scripts
├── launch-model.bat             # Windows model launcher
├── game_plan.md                 # Full game design document
├── sim_extention.md             # Simulation extension plans
├── 4-5-26_sim_issues_found.md   # Balance findings & fixes
└── game_codebase_moved_over.md  # Engine port documentation
```

---

## Agent Types

| Type | Role | LLM-Driven |
|------|------|-----------|
| **AI Dealer** | Autonomous drug dealer — buys, sells, travels, hires crew | Yes |
| **Companion** | Player ally — runs missions, provides intel, travels with boss | Yes |
| **Girlfriend** | Relationship partner — fondness tiers, danger events, missions | Yes |
| **Cop** | Law enforcement — patrols, builds cases, makes arrests | Tick-based |
| **DEA Agent** | Federal task force — targets high-tier dealers | Tick-based |
| **Hitman** | Contract killer — executes ordered hits | Tick-based |
| **Lawyer** | Legal defense — reduces sentences, fights cases | Tick-based |
| **Crew Member** | Hired muscle — loyalty, skills, betrayal risk | Tick-based |
| **Snitch** | Informant — feeds intel to cops, can be detected | Tick-based |
| **Production Supplier** | Source materials for drug manufacturing | Tick-based |
| **Cartel Enforcer** | Demands tribute, wages territorial wars | Tick-based |

---

## Tick Handlers (40+)

The simulation runs on a hybrid tick/event model. World simulation is tick-based, player/agent actions are event-scheduled with cooldowns.

**Core**: decay, economy, lifecycle, event processing, message responses
**Law**: cop patrols, prison processing, probation, federal task forces, financial investigation, snitch detection
**Crime**: robbery, cartel tribute, cartel wars, bounties, crew drama, dealer antagonism
**Social**: agent interactions, info propagation, girlfriend missions, companion travel
**Economy**: production, supply disruption, venue revenue, cost of living, asset management
**World**: city events, travel/arrivals, location updates, pool scaling, replacement spawning

---

## Key Design Decisions

### Why the LLM Only Outputs a Number

Small local models (9B parameters) can't reliably produce structured JSON or follow complex output formats. After extensive testing, the numbered-choice format achieves near-perfect parse rates. All context, all personality, all consequence previews are in the *input*. The output is just a selection.

### Why Deterministic Overrides

The LLM has blind spots. It won't reliably sell drugs when it should, won't travel when stuck, won't fence hot product. Critical economic actions are forced deterministically when preconditions are met — matching how real dealers operate on autopilot for routine business.

### Why Local Inference

The target is a Steam game. Every player runs their own AI opponents on their own GPU. No server costs. No cloud dependency. No internet required after download. A single RTX 3060 handles 30-50 AI dealers. An RTX 3090 handles 100+.

### Why Keep the TypeScript Sim

The C++ game client (`game/`) is the shipping product. The TypeScript engine (`engine/`) is a permanent testing rig — run 90-day simulations at high speed, catch balance issues, validate economy, audit every transaction in SQLite. Tweak in TypeScript, validate with sim, port to C++.

---

## Contributing

Open project. Fork it, mod it, build on it. Areas that need work:

- **C++ game client** — `game/` has scaffolding, needs full implementation
- **UI/frontend** — HTML/CSS game board design
- **More drugs** — heroin draft exists in config, not yet integrated
- **More cities** — Frankfurt draft exists, not yet integrated
- **Combat system** — player-vs-player confrontations
- **Multiplayer** — multiple human players in same world
- **Balance tuning** — economy still needs iteration (see sim findings docs)

---

## License

MIT License. Free for any use. See [LICENSE](LICENSE).

---

*Built with llama.cpp, TypeScript, SQLite, and nostalgia for an era of warehouse raves and questionable decisions.*
