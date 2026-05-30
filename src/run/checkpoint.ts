/**
 * CheckpointStore — holds each node's materialized NodeResult for a run.
 *
 * This is what makes "step backward" cursor-movement, not reverse computation
 * (SPEC §3): because nodes are pure, the stored output of an earlier node IS the
 * authoritative answer to "what did the data look like here?". The in-memory
 * impl is below; a future DiskCheckpointStore satisfies the same interface
 * (checkpoint-vs-recompute policy is deferred — SPEC §7).
 */

import type { NodeResult } from "../core/node.js";

export interface CheckpointStore {
  put(index: number, result: NodeResult): void;
  get(index: number): NodeResult | undefined;
  has(index: number): boolean;
}

export class InMemoryCheckpointStore implements CheckpointStore {
  private store = new Map<number, NodeResult>();

  put(index: number, result: NodeResult): void {
    this.store.set(index, result);
  }

  get(index: number): NodeResult | undefined {
    return this.store.get(index);
  }

  has(index: number): boolean {
    return this.store.has(index);
  }
}
