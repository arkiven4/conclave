/**
 * @fileoverview AgentMeet memory provider seam (BRAINSTORM.md P2 #7). Callers search an agent's past
 * through `getMemoryProvider()`; the built-in FTS5 index is the one implementation. A semantic provider
 * (local embeddings, mem0, ...) replaces it with `setMemoryProvider()` without touching callers.
 */
import { searchAgentSessions, type SearchHit } from './session-index.js';

export interface MemoryProvider {
  readonly name: string;
  search(agentId: string, query: string, limit: number): Promise<SearchHit[]>;
}

const builtin: MemoryProvider = { name: 'fts5', search: searchAgentSessions };
let current: MemoryProvider = builtin;

export const getMemoryProvider = (): MemoryProvider => current;
/** `undefined` restores the built-in provider. */
export function setMemoryProvider(p: MemoryProvider | undefined): void {
  current = p ?? builtin;
}
