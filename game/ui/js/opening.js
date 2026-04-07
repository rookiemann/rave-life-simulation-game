/**
 * Opening Screen — drug choice, city choice, venue choice.
 * Background seeding could start as choices are made.
 */

const Opening = {
  state: {
    drug: null,
    city: null,
    venue: null,
    phase: 'narrative', // narrative -> drug -> city -> venue -> ready
  },

  drugs: [
    { id: 'cocaine',   name: 'Cocaine',   desc: 'High risk, big money. Federal heat.' },
    { id: 'ecstasy',   name: 'Ecstasy',   desc: 'Rave scene. Best margins, low profile.' },
    { id: 'marijuana', name: 'Marijuana', desc: 'Safe and steady. High volume game.' },
    { id: 'ghb',       name: 'GHB',       desc: 'Cheap niche. Club scene drug.' },
    { id: 'ketamine',  name: 'Ketamine',  desc: 'Vet supply. Moderate margins.' },
    { id: 'benzos',    name: 'Benzos',    desc: 'Pharma pipeline. Steady demand.' },
    { id: 'steroids',  name: 'Steroids',  desc: 'Gym culture. Good margins.' },
    { id: 'rohypnol',  name: 'Rohypnol',  desc: 'Cheap. Club and party scene.' },
  ],

  cities: [
    { id: 'miami',       name: 'Miami',       desc: 'Cocaine gateway. Caribbean sun. Spring break money.' },
    { id: 'new_york',    name: 'New York',    desc: 'Premium prices. Wall Street demand. Highest stakes.' },
    { id: 'los_angeles', name: 'Los Angeles', desc: 'Rave capital. Gold\'s Gym. Hollywood money.' },
    { id: 'chicago',     name: 'Chicago',     desc: 'Warehouse raves. Midwest distribution hub.' },
    { id: 'houston',     name: 'Houston',     desc: 'I-10 corridor. Mexican supply line. Gym culture.' },
    { id: 'detroit',     name: 'Detroit',     desc: 'Techno birthplace. Blue collar. End of the chain.' },
  ],

  venues: [
    { id: 'diner',      name: '24/7 Diner',           desc: 'Quiet. Low-key. The kind of place where people mind their business and the coffee never stops.' },
    { id: 'strip_club', name: '24/7 Strip Club',      desc: 'Loud. Cash everywhere. The night crowd knows who\'s buying and who\'s selling.' },
    { id: 'bar',        name: 'Underground Bar',       desc: 'No sign out front. Regulars only. Old-school rules apply in here.' },
    { id: 'commercial', name: 'All-Night Bodega',      desc: 'Corner store that never closes. Everyone passes through eventually.' },
  ],

  narrativeText: "You just quit your job. $25,000 in cash — everything you've saved. You're done working for somebody else. It's 1995, and you're about to start a new life on the streets.",

  /** Initialize the opening screen */
  init() {
    this.typeNarrative();
  },

  /** Typewriter effect for opening narrative */
  async typeNarrative() {
    const el = document.getElementById('narrative-text');
    const text = this.narrativeText;
    el.textContent = '';
    el.classList.remove('done');

    for (let i = 0; i < text.length; i++) {
      el.textContent += text[i];
      await new Promise(r => setTimeout(r, 25));
    }

    el.classList.add('done');
    await new Promise(r => setTimeout(r, 600));
    this.showDrugChoice();
  },

  /** Show drug selection */
  showDrugChoice() {
    this.state.phase = 'drug';
    const area = document.getElementById('choice-area');
    area.classList.remove('hidden');
    area.innerHTML = `
      <p class="choice-label">What will you deal?</p>
      <div class="choice-grid drugs">
        ${this.drugs.map(d => `
          <button class="choice-btn" data-type="drug" data-id="${d.id}">
            <span class="choice-name">${d.name}</span>
            <span class="choice-desc">${d.desc}</span>
          </button>
        `).join('')}
      </div>
    `;
    this.bindChoiceButtons('drug');
  },

  /** Show city selection */
  showCityChoice() {
    this.state.phase = 'city';
    const area = document.getElementById('choice-area');
    area.innerHTML = `
      <p class="choice-label">Where will you set up?</p>
      <div class="choice-grid cities">
        ${this.cities.map(c => `
          <button class="choice-btn" data-type="city" data-id="${c.id}">
            <span class="choice-name">${c.name}</span>
            <span class="choice-desc">${c.desc}</span>
          </button>
        `).join('')}
      </div>
    `;
    this.bindChoiceButtons('city');
  },

  /** Show venue selection */
  showVenueChoice() {
    this.state.phase = 'venue';
    const cityName = this.cities.find(c => c.id === this.state.city)?.name || 'the city';
    const area = document.getElementById('choice-area');
    area.innerHTML = `
      <p class="choice-label">You're in ${cityName}. Where do you go looking?</p>
      <div class="choice-grid venues">
        ${this.venues.map(v => `
          <button class="choice-btn" data-type="venue" data-id="${v.id}">
            <span class="choice-name">${v.name}</span>
            <span class="choice-desc">${v.desc}</span>
          </button>
        `).join('')}
      </div>
    `;
    this.bindChoiceButtons('venue');
  },

  /** Bind click handlers to choice buttons */
  bindChoiceButtons(type) {
    const buttons = document.querySelectorAll(`[data-type="${type}"]`);
    buttons.forEach(btn => {
      btn.addEventListener('click', () => {
        // Deselect others
        buttons.forEach(b => b.classList.remove('selected'));
        btn.classList.add('selected');
        this.state[type] = btn.dataset.id;

        // Auto-advance after short delay
        setTimeout(() => {
          if (type === 'drug') this.showCityChoice();
          else if (type === 'city') this.showVenueChoice();
          else if (type === 'venue') this.showReady();
        }, 400);
      });
    });
  },

  /** Show enter button when all choices made */
  showReady() {
    this.state.phase = 'ready';
    const footer = document.getElementById('opening-footer');
    footer.classList.remove('hidden');

    document.getElementById('btn-enter').addEventListener('click', () => {
      this.enterGame();
    });
  },

  /** Transition to the game board */
  enterGame() {
    document.getElementById('screen-opening').classList.remove('active');
    document.getElementById('screen-game').classList.add('active');

    // Initialize the game board with player choices
    if (typeof Board !== 'undefined') {
      Board.init(this.state);
    }
  },
};
