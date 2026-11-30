import type { ModelPriority } from './model-service.protocol';

/**
 * Concurrency slots for one hosted model, shared by two kinds of caller.
 *
 * One FIFO queue let a worker's bulk embeds (a reindex, a night of
 * extraction) sit in front of a search's query embed and its rerank, so
 * the request path waited behind background work. Here a request call
 * takes any free slot and is always dequeued first; a background call
 * holds at most `backgroundShare` of the slots (at least one), so some
 * capacity is always left for whoever is waiting on an answer. Each
 * priority has its own bounded queue; `tryRun` refuses (returns null)
 * when that queue is full and the caller answers 429 at once.
 */
export class PriorityLimiter {
  private active = { request: 0, background: 0 };
  private readonly waiting: Record<ModelPriority, Array<() => void>> = {
    request: [],
    background: [],
  };
  private readonly backgroundCap: number;

  constructor(
    private readonly slots: number,
    private readonly maxQueued: number,
    backgroundShare = 0.5,
  ) {
    if (!Number.isInteger(slots) || slots < 1) {
      throw new Error(`PriorityLimiter slots must be a positive integer, got ${slots}`);
    }
    this.backgroundCap = Math.max(1, Math.floor(slots * backgroundShare));
  }

  inFlight(): number {
    return this.active.request + this.active.background;
  }

  pending(): number {
    return this.waiting.request.length + this.waiting.background.length;
  }

  /** Run `fn` in a slot, or null when `priority`'s queue is full. */
  tryRun<T>(priority: ModelPriority, fn: () => Promise<T>): Promise<T> | null {
    if (!this.canStart(priority) && this.waiting[priority].length >= this.maxQueued) return null;
    return this.acquire(priority).then(async () => {
      try {
        return await fn();
      } finally {
        this.release(priority);
      }
    });
  }

  private canStart(priority: ModelPriority): boolean {
    if (this.inFlight() >= this.slots) return false;
    // A request never waits behind queued background work; background
    // starts only while no request waits and within its share.
    if (priority === 'request') return true;
    return this.waiting.request.length === 0 && this.active.background < this.backgroundCap;
  }

  private acquire(priority: ModelPriority): Promise<void> {
    if (this.canStart(priority) && this.waiting[priority].length === 0) {
      this.active[priority]++;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.waiting[priority].push(resolve));
  }

  private release(priority: ModelPriority): void {
    this.active[priority]--;
    this.drain();
  }

  /** Hand free slots to waiters: requests first, then background within its share. */
  private drain(): void {
    for (;;) {
      const next = this.waiting.request.length > 0 ? 'request' : 'background';
      if (this.waiting[next].length === 0 || !this.canStartWaiting(next)) return;
      this.active[next]++;
      this.waiting[next].shift()!();
    }
  }

  private canStartWaiting(priority: ModelPriority): boolean {
    if (this.inFlight() >= this.slots) return false;
    return priority === 'request' || this.active.background < this.backgroundCap;
  }
}
