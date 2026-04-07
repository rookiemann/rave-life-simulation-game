# Rave Life — Steam Game Plan

## Date: 2026-04-05

---

## The Decision: C++ Native Game for Steam

### What We Have Now

- **TypeScript/Node.js game engine** (`engine/`) — 234 files, full simulation: 96 AI players, 8 drugs, 9 cities, 5 tiers, cop/syndicate systems, LLM-driven agent decisions, SQLite database
- **llama.cpp-tq** — TurboQuant build of llama.cpp with turbo3 KV cache support, compiles to `llama-server.exe`, serves LLM inference on port 8080
- **Qwen 3.5-9B Q4_K_M** — the model driving AI agent decisions, fits under 8GB VRAM
- **Old cruft** — `llama.cpp/` (unused vanilla build), `patches/` (empty), `game_codebase_moved_over.md` (port notes)

### The Architecture Decision

**Player's GPU runs the LLM, not graphics.** All good Steam games use GPU — this game uses it for genuinely intelligent AI opponents instead of rendering. The strategy/management sim genre doesn't need GPU-heavy graphics. Tested ceiling: 8GB VRAM.

The game ships as a self-contained package:
- Native C++ executable (game UI + game logic)
- `llama-server.exe` (bundled, spawned as subprocess)
- Model weights (~5GB GGUF file)
- No internet required, no cloud API, no external dependencies

### The Game

- **1:1 real-time scale** — not fast-forwarded like the sim
- **Human player** plays alongside AI opponents on the same board
- **Stuff to do during travel and downtime** — the game fills idle time with gameplay, unlike the sim which skips it
- **Visual game board** — city map, inventory, connections, heat gauges, event feed
- **Steam release** — achievements, cloud saves, overlay, leaderboards via Steamworks SDK

---

## Options We Weighed

### UI Framework Options

| Option | Language | GPU Usage | Pros | Cons |
|--------|----------|-----------|------|------|
| **SDL2 + Dear ImGui** | C++ | Minimal | Lightweight, compile-checkable, proven for Steam, zero VRAM overhead | Pixel-coordinate positioning, more screenshot rounds |
| **Electron** | TypeScript | Minimal (CPU compositing) | Hot reload, CSS layout, fast iteration with Claude | 150MB Chromium runtime, "web app in a wrapper" |
| **Tauri** | TypeScript + Rust | Minimal | 10MB vs Electron's 150MB, native feel | Node.js sidecar complexity, less mature Steam support |
| **Godot + GDExtension** | C++ | Low | Real 2D editor, good Steam integration, 40MB engine | Learning curve, C++ binding boilerplate |
| **Unity** | C# (not C++) | Medium | Visual editor, huge ecosystem | Wrong language (C#), GPU overhead competes with LLM, heavy engine |
| **Unreal** | C++ | Heavy | Native C++, AAA tooling | Massive overkill for 2D strategy sim, GPU-hungry |
| **Raylib** | C | Minimal | Dead simple API, one header | Less mature ecosystem than SDL2 |
| **SFML** | C++ | Minimal | Clean 2D API | Smaller community than SDL2 |

### Language Options for Game Logic

| Option | Pros | Cons |
|--------|------|------|
| **Keep TypeScript, wrap in Electron/Tauri** | Zero port effort, existing engine works, fast iteration with Claude | Ships a runtime, "not native" |
| **Port to C++** | Single native binary, no runtime dependency, pairs with llama.cpp naturally | Port effort (234 files), slower iteration |
| **Port to C#, use Unity** | Visual editor, huge asset store | Wrong ecosystem, GPU competition with LLM |

### Embedded HTML Renderer Options (the hybrid approach)

Many shipped Steam games render their UI with HTML/CSS inside a native C++ window. The player sees a game, not a browser — no URL bar, no tabs, just the game filling the window. This gives native .exe for Steam while keeping HTML/CSS for the game board.

| Option | Size | How It Works | Pros | Cons |
|--------|------|-------------|------|------|
| **WebView2** | 0 MB (pre-installed) | Uses Edge engine already on every Win 10/11 machine | Zero extra download, native window, Microsoft-maintained | Windows-only (Linux needs different solution later) |
| **Ultralight** | ~10 MB | Lightweight HTML renderer designed specifically for game UIs | Purpose-built for games, small footprint | Less community than CEF, commercial license for shipping |
| **CEF (Chromium Embedded Framework)** | ~150 MB | Full Chromium inside your app | Battle-tested, Steam's own client uses it | Heavy download, basically shipping a browser |

### Claude Code Workflow Considerations

- **C++ with embedded HTML (WebView2):** Best of both worlds. Claude compile-checks the C++ shell (`cmake --build`) AND reasons about HTML/CSS layout for the game board. Fewer screenshot rounds.
- **Pure C++ UI (SDL2 + ImGui):** Claude can compile-check but is blind to visual output — pixel-coordinate positioning requires many screenshot rounds.
- **Pure TypeScript/Web:** Fastest iteration but ships a runtime, not a native exe.
- **The decision:** C++ shell with HTML/CSS game board via WebView2. Native executable for Steam, HTML/CSS for the board where Claude can iterate effectively. The player sees a game window, not a browser.

### Why NOT Keep TypeScript for the Shipped Game

- The game needs to ship as a native Steam executable
- C++ pairs naturally with llama.cpp-tq (same language, same build system)
- No runtime dependency (no Node.js shipped with the game)
- Single coherent codebase for game + LLM inference

### Why Keep TypeScript Sim Alive

- Run 90-day simulations at 50x speed in minutes
- Catch balance issues, economy bugs, progression gaps before they hit the real game
- Fast iteration: change config, re-seed, run, audit SQLite
- The sim is a **permanent testing rig**, even after the C++ game ships
- Workflow: tweak in TypeScript -> validate with sim -> port validated changes to C++

---

## Chosen Stack

- **Language:** C++ (shell/backbone) + HTML/CSS/JS (game board UI)
- **UI Renderer:** WebView2 (Edge engine, pre-installed on Windows 10/11)
- **LLM Inference:** llama.cpp-tq (bundled llama-server.exe)
- **Database:** SQLite (same schema as TypeScript engine)
- **Steam Integration:** Steamworks SDK
- **Build System:** CMake
- **Art Style:** TBD (pixel art fits the 90s aesthetic and is achievable for small team)

### How It Fits Together

```
Player launches game.exe
        |
        +---> C++ shell (native window via WebView2)
        |       |
        |       +---> Spawns llama-server.exe (GPU, LLM inference)
        |       +---> Opens SQLite database (game state)
        |       +---> Manages Steam SDK (achievements, saves, overlay)
        |       +---> Serves game state to the HTML board via local bridge
        |
        +---> HTML/CSS/JS game board (rendered inside the native window)
                |
                +---> City map, player HUD, inventory, connections
                +---> Action menus (buy, sell, travel, hire crew, etc.)
                +---> Event feed (robberies, arrests, deals scrolling by)
                +---> All styled with CSS — looks like a game, not a webpage
```

The player sees ONE window. No browser chrome, no URL bar. Just the game board filling their screen. Under the hood, C++ runs the game logic and LLM, HTML/CSS renders the visuals.

## Project Structure

```
E:\AI_game_llama\
  engine/              <- TypeScript sim (UNTOUCHED -- permanent testing rig)
  game/                <- C++ game (NEW -- completely separate)
    CMakeLists.txt
    src/
      main.cpp         <- Entry point, creates WebView2 window, spawns llama-server
      game_engine/     <- Ported game logic (economy, connections, heat, tiers)
      llm/             <- HTTP client to llama-server for agent decisions
      db/              <- SQLite queries (same schema as TypeScript engine)
      bridge/          <- C++ <-> JS bridge (game state exposed to the HTML board)
      steam/           <- Steamworks SDK integration
    ui/                <- HTML/CSS/JS game board (rendered by WebView2)
      index.html       <- Main game board layout
      css/
        board.css      <- Game board styling (dark theme, 90s aesthetic)
        hud.css        <- Player HUD (cash, heat, rep, inventory)
      js/
        app.js         <- Game board logic, action menus, event feed
        city-map.js    <- Interactive 9-city node graph
        inventory.js   <- Drug inventory, asset management
        connections.js <- Connection tree, tier visualization
    assets/
      sprites/         <- Character portraits, city art, drug icons
      audio/           <- 90s ambient, deal sounds, cop sirens
      fonts/           <- Period-appropriate typography
    lib/               <- WebView2 loader, sqlite3, steamworks headers
  llama.cpp-tq/        <- LLM inference (UNTOUCHED -- ships as-is)
  models/              <- Model weights (UNTOUCHED)
  sim-output/          <- Sim logs (TypeScript engine output)
```

**Key principle:** `game/` and `engine/` are completely independent. Different languages, different build systems, different executables. They share the SQLite schema and the llama-server, nothing else. Working on one never touches the other.

### What Ships to the Player on Steam

```
RaveLife/
  RaveLife.exe         <- Native C++ executable (~5 MB)
  llama-server.exe     <- LLM inference engine (~5 MB)
  model.gguf           <- AI model weights (~5 GB)
  ui/                  <- HTML/CSS/JS game board assets (~2 MB)
  assets/              <- Art, audio, fonts (~TBD)
  steam_api64.dll      <- Steamworks SDK
```

Total install: ~5-6 GB (model weights are the bulk). WebView2 runtime is already on the player's machine (Windows 10/11).

---

---

## Current Sim Startup — How It Works Today

### The Sequence (from nothing to dealing)

```
1. CLI: npx tsx src/sim/index.ts --realistic --days=90
2. harness-realistic.ts:runRealisticSimulation()
   |
   +-- Bootstrap engine (src/index.ts:bootstrap())
   |   +-- Create Engine with LLM config (port 8080)
   |   +-- Build ~1,176 static NPC agents from plugin/characters.ts
   |       (cops, suppliers, venue owners, girlfriends, crime bosses)
   |   +-- Create ~45 NPC-owned venues
   |
   +-- LLM preflight health check (ABORT if fails)
   |
   +-- Clean stale data from previous runs
   |
   +-- Patch clock to GAME_START_MS (Jan 1, 1991, midnight)
   |
   +-- Spawn players (default 18, sim uses up to 96):
   |   For each player:
   |     1. rollTraits() -- random persona (bravery, fear, ambition, etc.)
   |     2. pickDrug(traits) -- brave+ambitious=cocaine, cautious=marijuana, balanced=ecstasy
   |     3. pickCity(traits, drug) -- vacancy-weighted, source cities BLOCKED
   |     4. Q.createPlayer() -- $25K cash, crash_pad lifestyle, assigned city+drug
   |     5. initializeNewPlayer(playerId, city, drug):
   |        a. Spawn companion (advisor NPC who becomes your first ally)
   |        b. Companion brings tier-1 supplier connection
   |        c. Create beeper asset ($200 status item)
   |        d. Discover 2-3 public selling spots
   |        e. Init faction standing (0 rep)
   |        f. Init player skills
   |        g. Create crash pad housing (free, invisible, unseizable)
   |        h. Place player + companion at 24/7 diner
   |        i. Companion sends first SMS ("Yo, I'm at the diner. I got us a connect...")
   |     6. Set nextActionAt = NOW (ready to act immediately)
   |
   +-- Spawn AI dealers (default 30, staggered 0-4 hours)
   |   Same pipeline as players: traits -> drug -> city -> initializeNewPlayer()
   |
   +-- Register companion players (staggered 2 hours after start)
   |
   +-- Enter main tick loop (1 tick = 30 game-seconds)
```

### Companion Assignment — How Their Attributes Work

The companion is NOT random — traits are biased for a loyal right-hand (src/brain/companion-spawner.ts):

| Trait | Range | Why |
|-------|-------|-----|
| Loyalty | 60-90 | High — your day one |
| Sociability | 50-80 | Social — knows people, brought the connect |
| Paranoia | 30-60 | Moderate — alert but not twitchy |
| Bravery | 40-80 | Decent courage — won't bail on you |
| Ambition | 30-60 | Low-moderate — follower, not competitor |

Remaining traits (fearFactor, greed, etc.) filled by `rollTraits(constraints)` with maxDeviation 10, floor 10, cap 90.

**Companion starting state:**
- $0 cash (boss fronts everything)
- Lives with boss (`housing_source: 'with_boss'`)
- Matches boss's lifestyle tier
- Authority level 1 (can buy/sell immediately)
- Trust 60 both directions (partner level)
- Two permanent "founding bond" memories (traumatic/unforgettable, one on each side)
- Name generated by LLM based on traits + city + companion role
- Same drug focus as boss
- Sends first SMS at spawn ("Yo, I'm at the diner. I got us a connect...")

### What A Fresh Player Has at Tick 1

| Item | Value |
|------|-------|
| Cash | $25,000 (dirty) |
| Drug focus | Assigned by traits (ecstasy/cocaine/marijuana + now all 8) |
| City | US city (source cities blocked for starting) |
| Connections | 1 tier-1 supplier (via companion) |
| Inventory | Nothing |
| Housing | Crash pad (free, 4 weeks prepaid) |
| Spots | 2-3 public spots discovered |
| Companion | 1 advisor NPC (at diner with you) |
| Beeper | 1 ($200 status item) |
| Location | 24/7 diner if city has one, otherwise street (player-init.ts L241) |
| Heat | 0 |
| Reputation | 0 |

### First Actions (What the AI Decides)

- Tick 1: No inventory + has cash = **BUY** from supplier (~$5K-10K spend)
- Tick 10-60: Has inventory = **SELL** at best spot (~$8K-15K revenue)
- Then: buy/sell loop begins, heat accumulates, connections form

### The "Blunt Entry" Problem

The current flow is purely mechanical:
- No character creation (traits are rolled randomly)
- No arrival moment (you just exist)
- No choices (drug/city assigned by algorithm)
- No orientation (no explanation of what you're looking at)
- No narrative (companion SMS is the only story beat)
- The diner meeting point exists but has no scene around it

### Starting Location Logic (Current)

Player and companion are placed together (player-init.ts L230-249):
1. Search city venues for a 24/7 diner (venue_type='diner', open_hour=0, close_hour=0, rep_gate=0)
2. If found: `current_location_type = 'venue'`, placed at the diner
3. If not found: `current_location_type = 'street'`, no specific location
4. Companion is set to same location as player

Every city is supposed to have a 24/7 diner seeded, so in practice players start at the diner. The street fallback exists as a safety net.

### Venues Are Physical Places

Venues are real in-game locations, not just data. The code already supports:
- Agents hang out at venues based on `venue_type_affinities` (hangouts.ts)
- Players have physical location (`current_location_type: 'venue'`, `current_location_id`)
- Encounters/approaches trigger between people at the same venue
- Different agent types appear at different venue types at different times of day

**Existing venue types:**

| Category | Types |
|----------|-------|
| Nightlife | bar, rave_venue, nightclub, strip_joint, mega_club, mid_club, after_hours, after_after_hours |
| Street/Commercial | bodega, barbershop, auto_shop, pool_hall, pawn_shop, car_wash, party_store |
| Food | diner, coffee_shop |
| Services | pharmacy, check_casher, recording_studio |
| Criminal | trap_house, social_club, escort_agency |

### NEW: Starting Location Choice System

**Design decision:** The human player CHOOSES where they start. The starting venue shapes who their companion is and how the companion's attributes are built.

Each US city gets **4 always-open (24/7) starting venues:**

| Venue | Vibe | Companion Shaped By |
|-------|------|---------------------|
| **24/7 Diner** | Safe, low-key, neutral ground | Loyal, cautious, street-smart — the reliable type who watches your back over coffee |
| **24/7 Strip Club** | Flashy, high-energy, money-oriented | Bold, social, ambitious — knows the nightlife scene, connects you to the party drug world |
| **24/7 Underground Bar** | Gritty, criminal, old-school | Brave, paranoid, experienced — hardened, knows the real game, connects to heavier product |
| **24/7 Open Commercial Place** | Legitimate front, business-minded | Smart, low paranoia, business-oriented — thinks about laundering, assets, long game |

**How it works:**
1. Player picks their starting city (6 US cities)
2. Player picks their drug focus (all 8 drugs available)
3. Player picks one of the 4 starting venues in that city
4. The venue choice biases the companion's trait constraints:
   - Diner → current companion traits (loyal follower)
   - Strip club → higher sociability, higher ambition, lower paranoia
   - Underground bar → higher bravery, higher paranoia, higher loyalty, lower sociability
   - Commercial place → lower paranoia, lower bravery, higher ambition, moderate loyalty
5. Companion is spawned with those biased traits + player's drug focus
6. Player and companion meet at the chosen venue — this IS the intro scene
7. The companion's personality (shaped by venue) influences early gameplay:
   - Strip club companion pushes you toward ecstasy/party drugs and nightlife spots
   - Underground bar companion pushes you toward cocaine/heavier product and street spots
   - Commercial companion pushes you toward laundering and asset accumulation early
   - Diner companion is balanced, follows your lead

### Drug Focus Selection

Currently: `pickDrug(traits)` assigns drug automatically based on bravery/fear/ambition. Player never chooses.

In the real game: **Player picks their drug focus.** All 8 drugs available:

| Drug | Risk | Margin | Source City | Pitch to Player |
|------|------|--------|-------------|-----------------|
| Cocaine | Highest | High ($20->$70) | Medellin | Big money, federal heat, heavy sentences |
| Ecstasy | Low | Highest ($4->$19) | Amsterdam | Rave scene, best margin, low profile |
| Marijuana | Lowest | Moderate ($66->$118) | Tijuana | Safe, steady, high volume |
| GHB | Low | Low ($3->$10) | Home-brewed | Cheap niche, club scene |
| Ketamine | Low | Moderate ($12->$30) | Vet diversion | Niche club drug, moderate margin |
| Benzos | Lowest | Low ($4->$10) | Tijuana pharmacies | Pharma supply, steady demand |
| Steroids | Low | Good ($15->$60) | Tijuana/home | Gym culture, decent margin |
| Rohypnol | Low | Low ($2->$10) | Colombia/Mexico | Cheap, club scene |

The drug choice affects: what connections form, what cities are valuable to travel to, what spots matter, heat profile, and how the companion's first supplier connection is set up.

**Implementation:** In the sim, `pickDrug()` stays automatic for AI players. For the human player in the C++ game, this becomes a selection screen before `initializeNewPlayer()` is called. The `drug_focus` field already exists on the player record — just needs to be player-chosen instead of algorithm-assigned.

**Implementation:** Modify `buildCompanionTraitConstraints()` in companion-spawner.ts to accept a venue type parameter. Modify `initializeNewPlayer()` to accept starting venue choice and player-chosen drug focus. Seed the 3 new 24/7 venue types in each US city.

---

## Game Opening — The Full New Game Flow

### Opening Screen (no save data exists yet)

The player launches the game for the first time. No database, no seeded world. Just an opening screen.

**Opening text/narration:**
> "It's 1995. You just quit your job. You have $25,000 in cash and you're about to start your journey as a drug dealer."

Then three choices, presented one at a time:

**Choice 1: "What drug will you deal in?"**
- All 8 drugs shown with risk/reward info
- Player picks one

**Choice 2: "What city will you start in?"**
- 6 US cities shown with character (Miami = cocaine gateway, Detroit = techno scene, etc.)
- Player picks one

**Choice 3: "Where do you go looking?"**
- Player doesn't know they're about to meet anyone — they're just picking where to go find drugs
- 4 venues in the chosen city offered up (diner, strip club, underground bar, commercial place)
- Each has a different vibe/description — the player picks based on gut instinct
- Player picks one, heads there

### Background Seeding During Choices

While the player is making these choices, the game is seeding in the background:
- Choice 1 picked → begin seeding static NPCs (~1,176 agents) + AI dealer players
- Choice 2 picked → continue seeding, prioritize the chosen city's venues/agents
- Choice 3 picked → finalize player record + companion spawn

By the time the player finishes choosing, the world is ready. The choices themselves ARE the loading screen.

### The Meeting — Companion Introduction

The game transitions from the choice screen to the game board. The player is now INSIDE their chosen venue. The board shows:

**The physical space:**
- The venue interior (visual representation of the diner/strip club/bar/commercial place)
- Other people present — NPCs hanging out based on venue_type_affinities from hangouts.ts
- The player's character

**The companion approaches (the player didn't expect this):**
- Player walked in looking for drugs, not a partner
- Someone at the venue notices them — reads them as new, out of place, carrying cash
- The companion approaches the player naturally — this triggers an LLM chat
- They feel each other out through conversation — the companion picks up that the player is looking to buy
- Companion reveals they know someone who sells, offers to connect them
- This feels like a chance encounter, not a scripted tutorial
- Under the hood: companion was seeded by the venue choice, attributes shaped by the location
- The companion becomes an instant connection (trust 60, partner level)

**What the companion brings:**
- A tier-1 supplier connection for the player's drug focus
- Street knowledge (discovered spots)
- Themselves — a loyal day-one partner
- $0 cash, no place to live (lives with the player from this point)

### The Companion's Dual Role

**Role 1 — In-game character:**
- Your day-one partner, advances through the game with you
- Has their own personality, opinions, loyalty, trust
- Can chat via LLM face-to-face or over SMS
- Can be sent on missions, deployed to other cities
- Relationship evolves based on how you treat them

**Role 2 — Business orchestrator (technical/behind the scenes):**
- Acts as the player's operations manager
- Handles the mechanical side of running the business when the player isn't micromanaging
- Executes standing orders (auto-buy when supplier has stock, auto-sell at good prices, manage crew payroll, etc.)
- The player gives high-level direction, the companion handles the details
- This is how a 1:1 real-time game stays playable — you can't personally execute every buy/sell/travel action 24/7
- The companion AI (companion-ai.ts) already has authority levels and boss directives for this
- Authority level controls what the companion can do autonomously vs what needs player approval

### The Game Board UI

Once inside the venue, the player sees the core game interface:

**Main area — Physical Location View:**
- Shows the current venue/location visually
- People present are visible (agents, other players, NPCs)
- Player can directly approach anyone visible → triggers LLM chat
- Player can be approached by NPCs → triggers LLM chat
- This is how all face-to-face interactions work throughout the game

**The 90s Phone (persistent UI element):**
- A physical phone graphic on the side of the screen
- Can be "pulled up" (expanded) or "put down" (minimized)
- Shows contacts list (companion is first contact after the meeting)
- Send/receive SMS messages to any contact
- Phone system already exists in the engine (SMS messaging between players/agents)
- The beeper (starting item) notifies of incoming messages
- Contacts grow as you meet people throughout the game

**Player interaction modes:**
1. **Face-to-face** — approach someone at your location → LLM chat opens
2. **Phone SMS** — pull up phone → text any contact → LLM responds as that character
3. **Be approached** — NPCs/agents come to you based on game events → LLM chat opens

All three modes use the same LLM for character dialogue. The companion is the first character you chat with, but the same system works for suppliers, crew, girlfriends, cops, everyone.

### What Already Exists in the Engine for This

| Feature | Engine Support | File |
|---------|---------------|------|
| SMS messaging | Full send/receive system | db/queries.ts (sendMessage) |
| Phone contacts | Contacts form on first message | player-init.ts (companion SMS) |
| Agent presence at venues | Hangout profiles per agent type | config/hangouts.ts |
| Approach/encounter system | Agents approach players at locations | handlers/agent-approach-tick.ts |
| LLM dialogue | Engine calls LLM for agent responses | handlers/message-responder.ts |
| Companion chat | Companion AI with personality | sim/companion-ai.ts |
| Venue as physical location | current_location_type + current_location_id | db/models.ts (Player) |
| Beeper notifications | Starting item, already seeded | game/player-init.ts |

**What works and should be kept:**
- Companion system (advisor who brings your first connection)
- Starting venue as meeting point (expanded from diner-only to 4 choices)
- SMS/phone system (already supports narrative delivery)
- The initializeNewPlayer() pipeline (mechanically sound, just needs venue param)
- Starting gear package (beeper, crash pad, spots, connection)

**What needs to be built for the real game:**
- Character creation screen (name, backstory, traits -- player chooses, not random)
- Drug selection (player picks their focus, informed by risk/reward info)
- City selection (player picks starting city, sees what each offers)
- Arrival scene (visual moment of entering the city)
- Diner scene (meet your companion, get oriented)
- First deal guided experience (not auto-decided by AI)
- HUD/board orientation (what am I looking at, what can I do)

### Key Files

| System | File | Key Lines |
|--------|------|-----------|
| Sim entry | src/sim/index.ts | Routes to harness-realistic |
| Main harness | src/sim/harness-realistic.ts | L606: runRealisticSimulation() |
| Player init | src/game/player-init.ts | L50-323: initializeNewPlayer() |
| AI dealer spawn | src/brain/ai-dealer-spawner.ts | L210-306: spawnAIDealer() |
| Bootstrap/seed | src/index.ts | L64-99: bootstrap() |
| NPC characters | src/plugin/characters.ts | ~1,176 agents across 9 cities |
| Action executor | src/sim/action-executor-realistic.ts | L94: executeRealisticAction() |
| Player AI (rules) | src/sim/player-ai.ts | L182-350: makePlayerDecision() |
| Player AI (LLM) | src/sim/player-llm.ts | L2155+: numbered option menu |
| Starting config | src/config/world.ts | L9-15: STARTING constants |
| Trait rolling | src/brain/ai-dealer-spawner.ts | rollTraits(), pickDrug() |
| Companion spawn | src/game/companion-spawn.ts | spawnCompanionPlayer() |

---

---

## The Ear — Companion Intel System

The companion is fed game data from "the Ear" — the intel/information propagation system already built into the engine. This means the companion can answer player questions about:

- Market prices and conditions in any city
- Which drugs are in demand, which are flooded
- Cop activity and heat levels
- Street rumors and events (robberies, busts, supply disruptions)
- Connection opportunities

The engine already has:
- `street_intel` table — intel items with categories (drug_market, law_enforcement, opportunity, etc.)
- `info-propagation.ts` — surfaces intel to players based on connections and location
- `getActiveIntelByCity()` — query for current intel in a city
- Intel types: hot_sell, bulk_opportunity, cop_crackdown, supply_disrupted, etc.

The companion system prompt includes Ear data so when the player asks "what's the price of coke in Miami?" or "are cops active tonight?", the companion answers from real game state, not hallucination.

---

## Cities — Starting Locations

All 9 cities exist in the game. Players can only START in the 6 US cities. Source cities are travel-to destinations for cheap supply.

| City | Role | Start? | Character |
|------|------|--------|-----------|
| Miami | Entry port | Yes | Cocaine gateway. Caribbean sun. Spring break money. |
| New York | Demand city | Yes | Premium prices. Wall Street demand. Highest stakes. |
| Los Angeles | Rave capital | Yes | Ecstasy/steroids. Gold's Gym. Hollywood money. |
| Chicago | Demand hub | Yes | Warehouse raves. Midwest distribution. |
| Houston | Secondary hub | Yes | I-10 corridor. Mexican supply line. Gym culture. |
| Detroit | End of chain | Yes | Techno birthplace. Blue collar. Gritty. |
| Amsterdam | Source (ecstasy) | No | Travel here to buy ecstasy cheap. |
| Medellin | Source (cocaine) | No | Travel here to buy cocaine cheap. |
| Tijuana | Transit (weed/pharma) | No | Travel here to buy marijuana, benzos, steroids cheap. |

Source cities blocked at spawn (`weight = 0` in `pickCity()`). The logic: you're an American starting in the US. Need to build up before traveling internationally.

---

## First Build — Game Board Prototype (Built 2026-04-05)

### What Was Built

Created the `game/` directory as a completely separate project from `engine/`. The board is an HTML/CSS/JS application rendered inside a C++ WebView2 shell.

### Files Created

```
game/
  CMakeLists.txt              <- CMake build, fetches WebView2 SDK automatically
  src/
    main.cpp                  <- Win32 + WebView2 shell (1400x900 window, F11 fullscreen)
  ui/
    index.html                <- Two screens: opening choices + game board
    css/
      game.css                <- Dark neon noir aesthetic (pink/blue/green neon on dark)
    js/
      app.js                  <- Entry point, initializes opening screen
      opening.js              <- Typewriter narrative + drug/city/venue selection
      board.js                <- Location panel, people present, companion chat, phone
      chat.js                 <- LLM chat system (direct HTTP to llama-server:8080)
```

### Opening Flow (as built)

1. **Typewriter narrative:** "You just quit your job. $25,000 in cash..."
2. **Drug choice:** 8 drugs in a 4x2 grid, each with risk/reward one-liner
3. **City choice:** 6 US cities in a 3x2 grid, each with character description
4. **Venue choice:** "You're in [city]. Where do you go looking?" — 4 venues in 2x2 grid
5. **Transition:** Screen fades to game board, player is inside chosen venue

### Game Board Layout (as built)

Three-panel layout:

**Left panel (280px) — Location:**
- Venue name and type header
- People present as clickable cards (companion highlighted green, ambient NPCs)
- Companion card shows "watching you" → "approaching you" → "your partner"
- Action buttons (Look Around, Leave)

**Center panel (flex) — Chat:**
- Chat header with character name and role tag
- Message area with left-aligned (them) and right-aligned (me) bubbles
- Typing indicator with animated dots
- Text input + Send button
- End Chat button

**Right panel (220px) — Phone:**
- Visual Motorola phone shell with green-on-black screen
- "BELL ATLANTIC" carrier, signal bars
- Contacts list (companion added after first meeting)
- Contacts are clickable to start SMS conversations

### LLM Chat System (as built)

**chat.js** talks directly to llama-server at `http://127.0.0.1:8080/v1/chat/completions`

Companion system prompt includes:
- Character name and personality (shaped by venue choice)
- Role description (day-one partner, street knowledge, knows a supplier)
- Player state (cash, drug, city, heat, rep, inventory)
- Ear intel (market conditions, cop activity, opportunities)
- Rules: stay in character, 1995 vibe, 1-3 sentences, never break fourth wall

**Interaction flow:**
1. Player enters venue → companion auto-approaches after 1.5 seconds
2. LLM generates an opening line (companion notices player, breaks the ice)
3. Player types responses, LLM replies in character
4. Conversation history maintained per character (last 10 messages for context)
5. After chat ends, companion added to phone contacts

### Companion Generation (as built in board.js)

Venue determines companion archetype:

| Venue | Name Pool | Personality |
|-------|-----------|-------------|
| Diner | Marco, Dex, Slim, Ray | Quiet, loyal, watches everything. Cautious but reliable. |
| Strip Club | Flash, Rico, Blaze, Ace | Loud, confident, knows nightlife. Flashy but connected. |
| Underground Bar | Ghost, Bones, Nails, Diesel | Hard, paranoid, been in the game. Few words, straight to business. |
| Bodega | Numbers, Smooth, Eddie, Clip | Sharp, thinks long-term, business-minded. Always has a plan. |

### Visual Style

- **Background:** Near-black (#0a0a0f) with subtle purple radial gradient on opening
- **Text:** Light gray (#c8c8d4) with bright white for emphasis
- **Neon accents:** Pink (#ff2d7b) for title, Blue (#00d4ff) for player actions, Green (#00ff88) for companion/money, Yellow (#ffdd00) for warnings, Purple (#b44aff) for locations
- **Fonts:** Share Tech Mono (monospace, techy) + Rajdhani (UI, clean)
- **Phone:** Green-on-black LCD screen mimicking a 90s Motorola
- **Cards/panels:** Dark card backgrounds (#1a1a28) with subtle borders, glow on hover

### How to Test (no C++ build required)

The HTML board can be opened directly in a browser for development:
1. Start llama-server on port 8080 (for companion chat)
2. Open `game/ui/index.html` in any browser
3. Opening plays → make choices → board loads → companion approaches → chat works

The C++ WebView2 shell (main.cpp) wraps this same HTML for the Steam release. During development, browser testing is faster.

---

## Minimum System Requirements (Target)

- **GPU:** 8GB VRAM (RTX 3060 / RTX 4060 tier)
- **RAM:** 16GB (model loading + game state)
- **Storage:** ~8GB (game + model weights)
- **OS:** Windows 10+ (Linux/Mac later)
- **CPU:** Anything modern (game logic is not CPU-intensive)
