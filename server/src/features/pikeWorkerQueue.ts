/**
 * What waits for the Pike worker, and which request goes next.
 *
 * The worker compiles one text at a time. A request the user waits for goes
 * first, but not always: while the pointer moves there may be one at any time,
 * and diagnostics would never get their turn.
 */

import { clampPriority, type QueueItem } from "./pikeWorkerTypes.js";

/** Far more than the open files and requests of one editor. */
const QUEUE_LENGTH_MAX = 1_000;

export class PikeWorkerQueue {
  /** By priority, the most urgent first. */
  private readonly lanes: [QueueItem[], QueueItem[], QueueItem[]] = [[], [], []];
  /** Whether the last one taken went before a more urgent one. */
  private hasOvertaken = false;

  get length(): number {
    return this.lanes.reduce((sum, lane) => sum + lane.length, 0);
  }

  /** Throws when the queue is full. */
  add(item: QueueItem): void {
    if (this.length >= QUEUE_LENGTH_MAX) throw new Error(`Pike worker has ${QUEUE_LENGTH_MAX} requests waiting`);
    this.lanes[clampPriority(item.priority)].push(item);
  }

  /**
   * Take the most urgent one, or one that has waited for `waitMsMax` behind
   * more urgent ones. Two such never go in a row while an urgent one waits.
   */
  next(waitMsMax: number, nowMs: number): QueueItem | undefined {
    const urgent = this.lanes.findIndex(lane => lane.length > 0);
    const overdue = this.hasOvertaken ? -1 : this.lanes.findIndex((lane, priority) =>
      priority > urgent && lane.length > 0 && nowMs - lane[0].queuedAtMs >= waitMsMax);
    this.hasOvertaken = overdue >= 0;
    return this.lanes[this.hasOvertaken ? overdue : urgent]?.shift();
  }

  /** Take all. */
  clear(): QueueItem[] {
    return this.lanes.flatMap(lane => lane.splice(0));
  }
}
