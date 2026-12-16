import type { SimState } from './types';

export type PendingCard = SimState['pending'][number];

/**
 * The first waiting card for one slot, or the first card of all when `slot` is
 * null.
 *
 * A linked screen owns one slot: 0 on the host phone, 1 on the guest phone.
 * A solo or shared-screen run passes null, so local co-op reaches player two's
 * card after player one has picked.
 */
export function nextPending(pending: SimState['pending'], slot: 0 | 1 | null): PendingCard | null {
  return pending.find((q) => slot === null || q.slot === slot) ?? null;
}
