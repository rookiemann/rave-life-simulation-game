/**
 * Game Board — location view, people present, companion chat, phone.
 */

const Board = {
  state: {
    drug: null,
    city: null,
    venue: null,
    cash: 25000,
    heat: 0,
    rep: 0,
    companion: null,
    chatActive: false,
    chatTarget: null,
  },

  /** Venue display names */
  venueNames: {
    diner:      { name: "Rosie's 24/7 Diner", type: 'DINER' },
    strip_club: { name: "The Gold Room", type: 'STRIP CLUB' },
    bar:        { name: "The Basement", type: 'UNDERGROUND BAR' },
    commercial: { name: "Lucky's Bodega", type: 'BODEGA' },
  },

  /** Generate companion based on venue choice */
  generateCompanion(venue, drug, city) {
    const archetypes = {
      diner: {
        names: ['Marco', 'Dex', 'Slim', 'Ray'],
        personality: 'Quiet, loyal, watches everything. Cautious but reliable. The kind who remembers every face.',
        role: 'companion',
      },
      strip_club: {
        names: ['Flash', 'Rico', 'Blaze', 'Ace'],
        personality: 'Loud, confident, knows everyone in the nightlife. Flashy but connected. Always working an angle.',
        role: 'companion',
      },
      bar: {
        names: ['Ghost', 'Bones', 'Nails', 'Diesel'],
        personality: 'Hard, paranoid, been in the game before. Few words, straight to business. Trusts nobody until they earn it.',
        role: 'companion',
      },
      commercial: {
        names: ['Numbers', 'Smooth', 'Eddie', 'Clip'],
        personality: 'Sharp, thinks long-term, business-minded. Talks about laundering before you make your first sale. Always has a plan.',
        role: 'companion',
      },
    };

    const arch = archetypes[venue] || archetypes.diner;
    const name = arch.names[Math.floor(Math.random() * arch.names.length)];

    return {
      id: 'companion_' + name.toLowerCase(),
      name,
      personality: arch.personality,
      role: 'companion',
      drug,
      city,
      venue,
    };
  },

  /** Initialize the board after opening choices */
  async init(choices) {
    this.state.drug = choices.drug;
    this.state.city = choices.city;
    this.state.venue = choices.venue;

    // Generate companion
    this.state.companion = this.generateCompanion(choices.venue, choices.drug, choices.city);

    // Update HUD
    this.updateHUD();

    // Set location
    const venueInfo = this.venueNames[choices.venue] || { name: 'Unknown', type: '???' };
    document.getElementById('location-name').textContent = venueInfo.name;
    document.getElementById('location-type').textContent = venueInfo.type;

    // Show people at venue (companion + some ambient NPCs)
    this.renderPeoplePresent();

    // Show location actions
    this.renderLocationActions();

    // Companion approaches after a moment
    await new Promise(r => setTimeout(r, 1500));
    this.companionApproaches();
  },

  /** Update HUD bar */
  updateHUD() {
    document.getElementById('hud-cash').textContent = '$' + this.state.cash.toLocaleString();
    document.getElementById('hud-heat-fill').style.width = this.state.heat + '%';
    document.getElementById('hud-rep').textContent = this.state.rep;
    document.getElementById('hud-drug').textContent = this.state.drug;
    document.getElementById('hud-city').textContent = this.state.city.replace('_', ' ');
    document.getElementById('hud-clock').textContent = '11:42 PM';
    document.getElementById('hud-date').textContent = 'Jan 1, 1995';
  },

  /** Render people present at the location */
  renderPeoplePresent() {
    const grid = document.getElementById('location-people');
    const comp = this.state.companion;

    // Ambient NPCs based on venue type
    const ambientNPCs = this.getAmbientNPCs(this.state.venue);

    grid.innerHTML = `
      <div class="person-card companion" data-id="${comp.id}" title="Click to approach">
        <div class="person-avatar">${comp.name[0]}</div>
        <div class="person-info">
          <div class="person-name">${comp.name}</div>
          <div class="person-role">watching you</div>
        </div>
      </div>
      ${ambientNPCs.map(npc => `
        <div class="person-card ${npc.type}" data-id="${npc.id}">
          <div class="person-avatar">${npc.name[0]}</div>
          <div class="person-info">
            <div class="person-name">${npc.name}</div>
            <div class="person-role">${npc.desc}</div>
          </div>
        </div>
      `).join('')}
    `;

    // Click to approach
    grid.querySelectorAll('.person-card').forEach(card => {
      card.addEventListener('click', () => {
        const id = card.dataset.id;
        if (id === comp.id) {
          this.startChat(comp);
        }
      });
    });
  },

  /** Get ambient NPCs for a venue */
  getAmbientNPCs(venue) {
    const npcs = {
      diner: [
        { id: 'npc1', name: 'Waitress', desc: 'pouring coffee', type: 'civilian' },
        { id: 'npc2', name: 'Old Man', desc: 'reading a newspaper', type: 'civilian' },
        { id: 'npc3', name: 'Two Guys', desc: 'talking low in the corner booth', type: 'civilian' },
      ],
      strip_club: [
        { id: 'npc1', name: 'Bouncer', desc: 'watching the door', type: 'civilian' },
        { id: 'npc2', name: 'Bartender', desc: 'mixing drinks', type: 'civilian' },
        { id: 'npc3', name: 'Group', desc: 'throwing cash at the stage', type: 'civilian' },
      ],
      bar: [
        { id: 'npc1', name: 'Bartender', desc: 'wiping glasses, not talking', type: 'civilian' },
        { id: 'npc2', name: 'Older Guy', desc: 'drinking alone, scars on his knuckles', type: 'civilian' },
        { id: 'npc3', name: 'Two Women', desc: 'smoking near the back exit', type: 'civilian' },
      ],
      commercial: [
        { id: 'npc1', name: 'Store Clerk', desc: 'behind the counter, watching TV', type: 'civilian' },
        { id: 'npc2', name: 'Kid', desc: 'buying cigarettes', type: 'civilian' },
        { id: 'npc3', name: 'Delivery Guy', desc: 'stacking boxes in the back', type: 'civilian' },
      ],
    };
    return npcs[venue] || npcs.diner;
  },

  /** Render location action buttons */
  renderLocationActions() {
    const actions = document.getElementById('location-actions');
    actions.innerHTML = `
      <button class="action-btn" id="action-look">LOOK AROUND</button>
      <button class="action-btn" id="action-leave">LEAVE</button>
    `;
  },

  /** Companion approaches — starts the intro chat */
  async companionApproaches() {
    const comp = this.state.companion;

    // Update the person card to show they're approaching
    const card = document.querySelector(`[data-id="${comp.id}"]`);
    if (card) {
      card.querySelector('.person-role').textContent = 'approaching you';
    }

    // Start chat automatically
    await this.startChat(comp, true);
  },

  /** Start a chat with a character */
  async startChat(character, isApproach = false) {
    this.state.chatActive = true;
    this.state.chatTarget = character;

    // Update chat header
    document.getElementById('chat-name').textContent = character.name;
    document.getElementById('chat-role-tag').textContent =
      character.role === 'companion' ? 'STRANGER' : character.role.toUpperCase();

    // Show input area and end button
    document.getElementById('chat-input-area').classList.remove('hidden');
    document.getElementById('btn-end-chat').classList.remove('hidden');

    // Clear previous messages
    const msgArea = document.getElementById('chat-messages');
    msgArea.innerHTML = '';

    // If approach, get opening line from LLM
    if (isApproach) {
      this.addTypingIndicator();

      const gameState = {
        cash: this.state.cash,
        drug: this.state.drug,
        city: this.state.city,
        heat: this.state.heat,
        rep: this.state.rep,
        inventory: 'nothing yet',
        earIntel: [
          `${this.state.drug} is available in ${this.state.city} from street-level connections`,
          'Prices are standard right now, no shortages or floods',
          'Cops are quiet tonight — low patrol activity',
        ],
      };

      const opening = await Chat.getOpeningLine(character, gameState);
      this.removeTypingIndicator();
      this.addMessage(character.name, opening, 'them');
    }

    // Wire up input
    const input = document.getElementById('chat-input');
    const sendBtn = document.getElementById('btn-send');
    const endBtn = document.getElementById('btn-end-chat');

    const sendMessage = async () => {
      const text = input.value.trim();
      if (!text) return;

      input.value = '';
      this.addMessage('You', text, 'me');
      this.addTypingIndicator();

      const gameState = {
        cash: this.state.cash,
        drug: this.state.drug,
        city: this.state.city,
        heat: this.state.heat,
        rep: this.state.rep,
        inventory: 'nothing yet',
        earIntel: [
          `${this.state.drug} is available in ${this.state.city} from street-level connections`,
          'Prices are standard right now, no shortages or floods',
          'Cops are quiet tonight — low patrol activity',
        ],
      };

      const reply = await Chat.sendMessage(character.id, text, character, gameState);
      this.removeTypingIndicator();
      this.addMessage(character.name, reply, 'them');
    };

    // Remove old listeners by cloning
    const newSendBtn = sendBtn.cloneNode(true);
    sendBtn.parentNode.replaceChild(newSendBtn, sendBtn);
    newSendBtn.addEventListener('click', sendMessage);

    const newInput = input.cloneNode(true);
    input.parentNode.replaceChild(newInput, input);
    newInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') sendMessage();
    });
    newInput.focus();

    // End chat button
    const newEndBtn = endBtn.cloneNode(true);
    endBtn.parentNode.replaceChild(newEndBtn, endBtn);
    newEndBtn.addEventListener('click', () => this.endChat());
  },

  /** Add a message to the chat */
  addMessage(sender, text, type) {
    const msgArea = document.getElementById('chat-messages');
    const div = document.createElement('div');
    div.className = `chat-msg ${type}`;
    div.innerHTML = `
      <div class="msg-sender">${sender}</div>
      <div class="msg-text">${text}</div>
    `;
    msgArea.appendChild(div);
    msgArea.scrollTop = msgArea.scrollHeight;
  },

  addTypingIndicator() {
    const msgArea = document.getElementById('chat-messages');
    const div = document.createElement('div');
    div.className = 'chat-typing';
    div.id = 'typing-indicator';
    div.textContent = '';
    msgArea.appendChild(div);
    msgArea.scrollTop = msgArea.scrollHeight;
  },

  removeTypingIndicator() {
    const el = document.getElementById('typing-indicator');
    if (el) el.remove();
  },

  /** End the current chat */
  endChat() {
    this.state.chatActive = false;
    this.state.chatTarget = null;

    document.getElementById('chat-input-area').classList.add('hidden');
    document.getElementById('btn-end-chat').classList.add('hidden');
    document.getElementById('chat-name').textContent = '--';
    document.getElementById('chat-role-tag').textContent = '--';

    // After first companion chat, update their role tag and add to phone contacts
    const comp = this.state.companion;
    if (comp) {
      document.getElementById('chat-role-tag').textContent = 'COMPANION';

      // Update person card
      const card = document.querySelector(`[data-id="${comp.id}"]`);
      if (card) {
        card.querySelector('.person-role').textContent = 'your partner';
      }

      // Add to phone
      this.addPhoneContact(comp.name, true);
    }
  },

  /** Add a contact to the phone */
  addPhoneContact(name, unread = false) {
    const contacts = document.getElementById('phone-contacts');
    // Clear "no contacts" message
    const empty = contacts.querySelector('.phone-empty');
    if (empty) empty.remove();

    const div = document.createElement('div');
    div.className = 'phone-contact';
    div.innerHTML = `
      <div class="phone-contact-indicator ${unread ? 'unread' : ''}"></div>
      <div class="phone-contact-name">${name}</div>
    `;
    div.addEventListener('click', () => {
      // Switch to SMS view (future feature)
      if (this.state.companion && name === this.state.companion.name) {
        this.startChat(this.state.companion);
      }
    });
    contacts.appendChild(div);
  },
};
