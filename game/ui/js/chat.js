/**
 * LLM Chat System — talks to llama-server on port 8080.
 * Handles conversation with any character (companion, supplier, etc.)
 */

const LLM_URL = 'http://127.0.0.1:8080/v1/chat/completions';

const Chat = {
  /** Current conversation history (per-character) */
  conversations: {},

  /** Currently chatting with */
  activeCharId: null,

  /**
   * Build the system prompt for a character.
   * Includes personality, game knowledge from the Ear, current situation.
   */
  buildSystemPrompt(character, gameState) {
    const earData = gameState.earIntel || [];
    const earBlock = earData.length > 0
      ? `\n\nINTEL YOU'VE HEARD (street knowledge, rumors, the Ear):\n${earData.map(i => `- ${i}`).join('\n')}`
      : '';

    const playerInfo = `
PLAYER STATUS:
- Cash: $${gameState.cash?.toLocaleString() ?? '25,000'}
- Drug: ${gameState.drug || 'unknown'}
- City: ${gameState.city || 'unknown'}
- Heat: ${gameState.heat ?? 0}/100
- Reputation: ${gameState.rep ?? 0}
- Inventory: ${gameState.inventory || 'nothing yet'}`;

    if (character.role === 'companion') {
      return `You are ${character.name}, a street-smart companion in a 1995 drug dealing game. You are the player's day-one partner — loyal, resourceful, and hungry.

PERSONALITY: ${character.personality || 'Loyal, street-smart, direct. You keep it real.'}

YOUR BACKGROUND: You're homeless and broke but you know the streets. You approached the player because you could tell they had cash and ambition. You have a connection who can supply ${gameState.drug || 'product'}.

YOUR ROLE:
- You're the player's right hand. You help them navigate the drug game.
- You know the streets, the prices, the dangers. Share what you know when asked.
- You can answer questions about how things work — buying, selling, heat, cops, connections.
- You're not a tutorial NPC. You're a real character with opinions and a survival instinct.
- Keep responses SHORT and natural. 1-3 sentences. This is a text conversation, not a speech.
- Talk like it's 1995. No modern slang. Street talk, direct, no fluff.
- If asked about game mechanics, answer in-character (e.g., "heat" = "cops watching you").
${playerInfo}${earBlock}

RULES:
- Stay in character. You are ${character.name}, not an AI.
- Never break the fourth wall. Never mention "the game" or "game mechanics."
- Keep it SHORT. 1-3 sentences max unless explaining something complex.
- Be direct. Street talk. 1995 vibe.`;
    }

    // Default NPC prompt
    return `You are ${character.name}, a character in a 1995 street scene. Role: ${character.role || 'stranger'}.
Personality: ${character.personality || 'Guarded, street-aware.'}
Keep responses to 1-3 sentences. Stay in character. 1995 vibe, no modern references.
${playerInfo}`;
  },

  /**
   * Send a message and get LLM response.
   */
  async sendMessage(characterId, playerMessage, character, gameState) {
    if (!this.conversations[characterId]) {
      this.conversations[characterId] = [];
    }

    const history = this.conversations[characterId];
    history.push({ role: 'user', content: playerMessage });

    // Build messages array for LLM
    const systemPrompt = this.buildSystemPrompt(character, gameState);
    const messages = [
      { role: 'system', content: systemPrompt },
      ...history.slice(-10), // Last 10 messages for context window
    ];

    try {
      const response = await fetch(LLM_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'local',
          messages,
          max_tokens: 200,
          temperature: 0.8,
          stop: ['\n\n'],
        }),
      });

      if (!response.ok) throw new Error(`LLM error: ${response.status}`);

      const data = await response.json();
      const reply = data.choices?.[0]?.message?.content?.trim() || '...';

      history.push({ role: 'assistant', content: reply });
      return reply;
    } catch (err) {
      console.error('LLM call failed:', err);
      return '*looks at you but says nothing*';
    }
  },

  /**
   * Get an opening line from a character (no player message needed).
   */
  async getOpeningLine(character, gameState) {
    const systemPrompt = this.buildSystemPrompt(character, gameState);
    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: '[The player just walked in and sat down. You notice them — they look new, carrying cash, looking around like they\'re searching for something. You decide to approach. What do you say to break the ice?]' },
    ];

    try {
      const response = await fetch(LLM_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'local',
          messages,
          max_tokens: 150,
          temperature: 0.9,
        }),
      });

      if (!response.ok) throw new Error(`LLM error: ${response.status}`);

      const data = await response.json();
      const reply = data.choices?.[0]?.message?.content?.trim() || 'Yo. You new around here?';

      // Store as start of conversation
      if (!this.conversations[character.id]) {
        this.conversations[character.id] = [];
      }
      this.conversations[character.id].push({ role: 'assistant', content: reply });

      return reply;
    } catch (err) {
      console.error('LLM opening line failed:', err);
      return 'Yo. You new around here?';
    }
  },

  /** Clear conversation for a character */
  clearConversation(characterId) {
    delete this.conversations[characterId];
  },
};
