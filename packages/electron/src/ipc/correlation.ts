/** Correlation ids waiting per key (above the preload's batch size); beyond these bounds pairing stops. */
const MAX_PER_KEY = 512;
const MAX_KEYS = 1_000;

interface Waiting {
  readonly corr: string;
  /** Order of arrival across every key, for {@link CorrelationQueue.clearPrefix}'s `before`. */
  readonly seq: number;
}

/**
 * Main-side request ids, first in, first out per (page, frame, channel), waiting for the renderer's
 * record of the same message (which arrives later through the uplink). IPC from one frame keeps its
 * order per channel (ADR-0003), so the k-th renderer request is the k-th main-side one.
 */
export class CorrelationQueue {
  readonly #queues = new Map<string, Waiting[]>();
  #seq = 0;

  push(key: string, corr: string): void {
    let queue = this.#queues.get(key);
    if (!queue) {
      if (this.#queues.size >= MAX_KEYS) this.#queues.delete(this.#queues.keys().next().value ?? key);
      queue = [];
      this.#queues.set(key, queue);
    }
    queue.push({ corr, seq: this.#seq++ });
    // Overflow means the renderer's records fell behind: forget the key rather than pair wrongly.
    if (queue.length > MAX_PER_KEY) this.#queues.delete(key);
  }

  /** A point in time: ids pushed from now on are not cleared by `clearPrefix(prefix, mark)`. */
  mark(): number {
    return this.#seq;
  }

  /**
   * Forget the waiting ids whose key starts with `prefix` (a frame whose renderer dropped records, or a
   * document that is gone); with `before`, only those pushed before that {@link mark}.
   */
  clearPrefix(prefix: string, before = Number.POSITIVE_INFINITY): void {
    for (const [key, queue] of [...this.#queues]) {
      if (!key.startsWith(prefix)) continue;
      // Each queue is in arrival order: the older ids are at its front.
      let stale = 0;
      while (stale < queue.length && (queue[stale]?.seq ?? before) < before) stale++;
      if (stale === queue.length) this.#queues.delete(key);
      else if (stale > 0) queue.splice(0, stale);
    }
  }

  /** The oldest waiting id for this key, if any. */
  take(key: string): string | undefined {
    const queue = this.#queues.get(key);
    const corr = queue?.shift()?.corr;
    if (queue?.length === 0) this.#queues.delete(key);
    return corr;
  }
}
