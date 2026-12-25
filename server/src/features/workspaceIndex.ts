/**
 * WorkspaceIndex: in-memory per-file symbol table index with cross-file links.
 * See architecture decision 0010 for design rationale.
 *
 * This file re-exports the main class from workspaceIndexClass.ts to maintain
 * backward compatibility for existing imports.
 */

export { WorkspaceIndex } from "./workspaceIndexClass";
export type {
  PikeVersionDirective,
  FileEntry,
  WorkspaceIndexOptions,
  OnDemandIndexFn,
  DependencyMap,
  IndexEntryLifecycle,
} from "./workspaceTypes";
export { ModificationSource, ModificationSource as ModificationSourceValue } from "./workspaceTypes";
export type { ResourceConfiguration, ResourceStateValue, ResourceStateNotification, IndexingMode, MemoryBudget, HibernationStateValue } from "./resourceTypes";
export { ResourceStateTracker, createResourceStateSender } from "./resourceState";
