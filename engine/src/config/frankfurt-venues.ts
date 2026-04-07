/**
 * Frankfurt Venues — NOT YET WIRED IN.
 *
 * Standalone venue definitions for Frankfurt. When integrated, add to
 * ALL_NAMED_VENUES in venues.ts as: frankfurt: FRANKFURT_VENUES
 *
 * Frankfurt's venue landscape reflects two worlds colliding:
 * - The Bahnhofsviertel: Europe's most notorious open drug market,
 *   dive bars, heroin scene, sex work, concentrated misery
 * - Sachsenhausen & Westend: nightlife strip, techno clubs, banker bars,
 *   apfelwein taverns, upscale cocaine market
 *
 * Frankfurt also had a significant techno scene in the 90s — Dorian Gray
 * (inside the airport!), Omen, and the Cocoon events. Sven Väth built
 * his empire here. Techno + heroin = Frankfurt's unique cocktail.
 *
 * 8 nightlife + 6 daytime = 14 venues total
 */

// When wiring in, import this type from venues.ts:
// import type { NamedVenueDef } from './venues.js';
// For now, define inline to keep standalone:
interface NamedVenueDef {
  name: string;
  city: string;
  venue_type: string;
  spot_type: string;
  hierarchy_template: string;
  org_id_ref?: string;
  open_hour: number;
  close_hour: number;
  heat_multiplier: number;
  price_multiplier: number;
  demand_multiplier: number;
  rep_gate: number;
  mob_tribute_rate: number;
  preferred_drugs: string[];
  neighborhood: string;
  description: string;
  marathon_day?: string;
  marathon_close_hour?: number;
}

// ════════════════════════════════════════════════════════════
// FRANKFURT VENUES (8 nightlife + 6 daytime = 14)
// ════════════════════════════════════════════════════════════

export const FRANKFURT_VENUES: NamedVenueDef[] = [

  // ── Techno Clubs ─────────────────────────────────────────
  // Frankfurt was a techno capital. Dorian Gray was literally inside
  // the airport terminal — you could fly in, party, and fly out.

  { name: 'Dorian Gray', city: 'frankfurt', venue_type: 'mega_club', spot_type: 'club',
    hierarchy_template: 'mega_club',
    open_hour: 23, close_hour: 8,
    heat_multiplier: 0.15,     // Inside the airport — security is venue's, not police
    price_multiplier: 1.5,
    demand_multiplier: 2.0,
    rep_gate: 15,
    mob_tribute_rate: 0.0,     // Independent — no org controls it
    preferred_drugs: ['ecstasy', 'cocaine', 'ketamine', 'ghb'],
    neighborhood: 'Flughafen',
    description: 'Legendary techno club INSIDE Frankfurt airport. Terminal 1 basement. Sven Väth residency. Ecstasy paradise surrounded by departure gates.',
    marathon_day: 'saturday', marathon_close_hour: 14,
  },

  { name: 'Omen', city: 'frankfurt', venue_type: 'mega_club', spot_type: 'club',
    hierarchy_template: 'mega_club',
    open_hour: 23, close_hour: 6,
    heat_multiplier: 0.2,
    price_multiplier: 1.4,
    demand_multiplier: 1.8,
    rep_gate: 12,
    mob_tribute_rate: 0.0,
    preferred_drugs: ['ecstasy', 'cocaine', 'ketamine'],
    neighborhood: 'Junghofstraße',
    description: 'Frankfurt techno institution. Raw industrial space. Where Sven Väth started. Harder crowd than Dorian Gray.',
  },

  { name: 'XS', city: 'frankfurt', venue_type: 'mid_club', spot_type: 'club',
    hierarchy_template: 'mid_club',
    open_hour: 23, close_hour: 5,
    heat_multiplier: 0.3,
    price_multiplier: 1.3,
    demand_multiplier: 1.5,
    rep_gate: 8,
    mob_tribute_rate: 0.05,
    preferred_drugs: ['ecstasy', 'cocaine'],
    neighborhood: 'Sachsenhausen',
    description: 'Sachsenhausen party strip club. Mixed electronic music. Tourist and local crowd. Steady pill demand.',
  },

  // ── Sachsenhausen Nightlife ──────────────────────────────
  // South bank of the Main river. Apfelwein (apple wine) taverns
  // by day, nightlife strip by night.

  { name: 'Zum Gemalten Haus', city: 'frankfurt', venue_type: 'bar', spot_type: 'bar',
    hierarchy_template: 'bar_lounge',
    open_hour: 11, close_hour: 0,
    heat_multiplier: 0.5,
    price_multiplier: 1.1,
    demand_multiplier: 1.0,
    rep_gate: 5,
    mob_tribute_rate: 0.0,
    preferred_drugs: ['cocaine', 'marijuana'],
    neighborhood: 'Sachsenhausen',
    description: 'Traditional apfelwein tavern. Old Frankfurt. Locals-only back room where quiet deals happen over Handkäse and Ebbelwoi.',
  },

  // ── Westend / Banking District ───────────────────────────
  // Where the money is. Cocaine market for bankers.

  { name: 'Jimmy\'s Bar', city: 'frankfurt', venue_type: 'bar', spot_type: 'bar',
    hierarchy_template: 'bar_lounge',
    open_hour: 18, close_hour: 3,
    heat_multiplier: 0.4,
    price_multiplier: 1.6,     // Premium pricing — banker clientele pays up
    demand_multiplier: 1.4,
    rep_gate: 15,
    mob_tribute_rate: 0.0,
    preferred_drugs: ['cocaine', 'ecstasy'],
    neighborhood: 'Westend',
    description: 'Upscale hotel bar. Deutsche Bank crowd. Cocaine in the bathroom, mergers on the floor. Premium prices, premium clients.',
  },

  // ── Bahnhofsviertel ──────────────────────────────────────
  // The open drug market. Dive bars, sex work, heroin.
  // This is Frankfurt's dark heart.

  { name: 'Elbestraße Kneipe', city: 'frankfurt', venue_type: 'bar', spot_type: 'bar',
    hierarchy_template: 'bar_lounge',
    open_hour: 10, close_hour: 2,
    heat_multiplier: 0.7,
    price_multiplier: 0.9,     // Cheap — this is the gutter
    demand_multiplier: 1.6,    // High demand — heroin market
    rep_gate: 0,               // No gate — anyone walks in
    mob_tribute_rate: 0.08,    // Turkish networks collect
    preferred_drugs: ['heroin', 'cocaine', 'benzos'],
    neighborhood: 'Bahnhofsviertel',
    description: 'Dive bar on Elbestraße. Heart of the open drug market. Heroin deals at the bar. Everyone from junkies to wholesalers passes through.',
  },

  { name: 'Taunusstraße Corner', city: 'frankfurt', venue_type: 'trap_house', spot_type: 'trap_house',
    hierarchy_template: 'trap_house',
    open_hour: 0, close_hour: 0,  // 24 hours — the street never closes
    heat_multiplier: 1.5,
    price_multiplier: 1.0,
    demand_multiplier: 2.0,    // Highest heroin demand in the city
    rep_gate: 10,
    mob_tribute_rate: 0.12,    // Turkish networks control this block
    preferred_drugs: ['heroin'],
    neighborhood: 'Bahnhofsviertel',
    description: 'The block. Taunusstraße open heroin market. Internationally notorious. Deals happen in plain sight. Cops know, harm reduction policy keeps them back. Turkish wholesalers supply from above.',
  },

  { name: 'Kaiser Kino', city: 'frankfurt', venue_type: 'strip_joint', spot_type: 'strip_club',
    hierarchy_template: 'strip_club_low',
    open_hour: 18, close_hour: 4,
    heat_multiplier: 0.6,
    price_multiplier: 1.0,
    demand_multiplier: 1.2,
    rep_gate: 5,
    mob_tribute_rate: 0.08,
    preferred_drugs: ['heroin', 'cocaine', 'benzos'],
    neighborhood: 'Bahnhofsviertel',
    description: 'Seedy Bahnhofsviertel strip joint. Sex work meets drug trade. Back rooms for deals. Where the two economies of the quarter overlap.',
  },

  // ── Daytime / Always Open ────────────────────────────────

  { name: 'Mehmet\'s Döner', city: 'frankfurt', venue_type: 'diner', spot_type: 'diner',
    hierarchy_template: 'diner',
    open_hour: 0, close_hour: 0,   // 24 hours
    heat_multiplier: 0.6,
    price_multiplier: 1.0,
    demand_multiplier: 0.5,
    rep_gate: 0,
    mob_tribute_rate: 0.0,
    preferred_drugs: ['heroin', 'marijuana', 'benzos'],
    neighborhood: 'Bahnhofsviertel',
    description: '24-hour döner kebab near the Hauptbahnhof. Neutral ground. Everyone eats here — dealers, cops, addicts, bankers. The owner sees everything, says nothing.',
  },

  { name: 'Türkischer Kulturverein', city: 'frankfurt', venue_type: 'social_club', spot_type: 'social_club',
    hierarchy_template: 'social_club',
    open_hour: 0, close_hour: 0,
    heat_multiplier: 0.1,      // Very low — private, members only
    price_multiplier: 1.3,
    demand_multiplier: 0.8,
    rep_gate: 35,              // High — you need an introduction
    mob_tribute_rate: 0.0,
    preferred_drugs: ['heroin'],
    neighborhood: 'Gallus',
    description: 'Turkish cultural association in Gallus. Tea, backgammon, and wholesale heroin negotiations. Where the real supply chain decisions are made. Invitation only.',
  },

  { name: 'Kaiserstraße Barbershop', city: 'frankfurt', venue_type: 'barbershop', spot_type: 'barbershop',
    hierarchy_template: 'barbershop',
    open_hour: 9, close_hour: 19,
    heat_multiplier: 0.3,
    price_multiplier: 1.0,
    demand_multiplier: 0.6,
    rep_gate: 5,
    mob_tribute_rate: 0.0,
    preferred_drugs: ['heroin', 'cocaine', 'marijuana'],
    neighborhood: 'Bahnhofsviertel',
    description: 'Turkish barbershop on Kaiserstraße. Haircuts in front, introductions in back. A first step into the wholesale network.',
  },

  { name: 'Drogennotdienst', city: 'frankfurt', venue_type: 'diner', spot_type: 'diner',
    hierarchy_template: 'diner',
    open_hour: 8, close_hour: 20,
    heat_multiplier: 0.2,      // Harm reduction — cops don't raid this
    price_multiplier: 0.8,
    demand_multiplier: 0.4,
    rep_gate: 0,
    mob_tribute_rate: 0.0,
    preferred_drugs: ['heroin', 'benzos'],
    neighborhood: 'Bahnhofsviertel',
    description: 'Drug emergency services / needle exchange. Supervised injection site. Harm reduction in action. Low heat — police leave it alone by policy. Good intel source, connects you to the addict population.',
  },

  { name: 'Schäfer Pfandleihe', city: 'frankfurt', venue_type: 'diner', spot_type: 'pawn_shop',
    hierarchy_template: 'pawn_shop',
    open_hour: 10, close_hour: 18,
    heat_multiplier: 0.4,
    price_multiplier: 1.0,
    demand_multiplier: 0.5,
    rep_gate: 5,
    mob_tribute_rate: 0.0,
    preferred_drugs: ['heroin', 'cocaine'],
    neighborhood: 'Bahnhofsviertel',
    description: 'Pawn shop near the station. Fences stolen goods. Where addicts trade watches and jewelry for cash for the next fix. Connection point between the desperate and the suppliers.',
  },
];
