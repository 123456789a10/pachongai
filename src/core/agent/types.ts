/**
 * Minimal agent identity. Runtime capabilities live in runtime-types.ts.
 *
 * @module @deepseek-ai/dsh-agent
 */

/** Session handle visible to an Agent. */
export interface AgentSession {
  readonly id: string
}

/** Public live-agent handle; runtime-types.ts augments its capabilities. */
export interface Agent {
  /** Session-backed agent identity. */
  readonly id: string
}
