/**
 * Western Union Expiry Tick — returns uncollected transfers to senders.
 *
 * Runs daily (~every 336 ticks via lifecycle-tick).
 * Transfers that sit for 48h without pickup are expired and refunded.
 */

import * as Q from '../db/queries.js';

export async function processWUExpiryTick(): Promise<number> {
  const expired = await Q.expireWUTransfers();
  if (expired.length === 0) return 0;

  let refunded = 0;
  for (const transfer of expired) {
    try {
      // Return full amount to sender (including fee — WU only charges on successful transfers)
      await Q.adjustCash(transfer.sender_id, transfer.amount_sent, 0);

      // SMS the sender
      await Q.sendMessage(
        '00000000-0000-0000-0000-000000000000', // SYSTEM sender
        'agent',
        transfer.sender_id,
        transfer.sender_type,
        `Your Western Union transfer of $${transfer.amount_sent.toFixed(0)} was not picked up and has been returned to you.`
      );
      refunded++;
    } catch (err: any) {
      console.warn(`[wu-expiry] Failed to refund transfer ${transfer.id}: ${err.message}`);
    }
  }

  if (refunded > 0) {
    console.log(`[wu-expiry] Expired ${refunded} uncollected transfers, refunded to senders`);
  }

  return refunded;
}
