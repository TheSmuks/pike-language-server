/**
 * What waits for the Pike worker, and which request goes next.
 *
 * The worker compiles one text at a time. A request the user waits for goes
 * first, but not always: while the pointer moves there may be one at any time,
 * and diagnostics would never get their turn.
 */

import { clampPriority, PikePriority, type QueueItem } from "./pikeWorkerTypes.js";

/** Far more than the open files and requests of one editor. */
const QUEUE_LENGTH_MAX = 1_000;

export class PikeWorkerQueue {
  /** By priority, the most urgent first. */
  private readonly lanes: [QueueItem[], QueueItem[], QueueItem[]] = [[], [], []];
  /** The lane of the last one taken. It held back what waits in the lanes behind it. */
  private lastLane: number = PikePriority.background;
  /** Until when nothing was held back. */
  private freeUntilMs = 0;
  private hasDiscounted = false;

  get length(): number {
    return this.lanes.reduce((sum, lane) => sum + lane.length, 0);
  }

  /** Throws when the queue is full. */
  add(item: QueueItem): void {
    if (this.length >= QUEUE_LENGTH_MAX) throw new Error(`Pike worker has ${QUEUE_LENGTH_MAX} requests waiting`);
    this.lanes[clampPriority(item.priority)].push(item);
  }

  /**
   * Take the most urgent one, or a background one that more urgent ones have
   * held back for more than `waitMsMax`. To be called when the worker is free.
   *
   * Held back since it was queued, or since the last background one was done:
   * what it waited for others like it is not the urgent ones' doing. Counted
   * from when it was queued, all of a crowd are overdue, and a compile came
   * between any two requests of a hover (ADR 0051).
   */
  next(waitMsMax: number, nowMs: number): QueueItem | undefined {
    const hasHeldBack = this.lanes.some((lane, priority) => priority > this.lastLane && lane.length > 0);
    if (!hasHeldBack) this.freeUntilMs = nowMs;
    const urgent = this.lanes.findIndex(lane => lane.length > 0);
    const heldBack = this.lanes.findIndex((lane, priority) =>
      priority > urgent && lane.length > 0 && nowMs - Math.max(lane[0].queuedAtMs, this.freeUntilMs) > waitMsMax);
    const taken = heldBack >= 0 ? heldBack : urgent;
    this.lastLane = taken;
    if (taken > 0) this.hasDiscounted = false;
    return this.lanes[taken]?.shift();
  }

  /**
   * The one just taken gets a new process, whose start takes longer than a
   * hover may hold others back. Counts for one start until a background one
   * goes: with a new process for every request they would never go.
   */
  discountStart(): void {
    if (this.hasDiscounted) return;
    this.lastLane = PikePriority.background;
    this.hasDiscounted = true;
  }

  /** Take all. */
  clear(): QueueItem[] {
    return this.lanes.flatMap(lane => lane.splice(0));
  }
}
