/**
 * Minimal runtime contract: options, lifecycle, input delivery, cancellation,
 * and the events a driver emits.
 *
 * The upstream copy also carries inbox splicing, model selection, maintenance
 * tasks, streaming publication, and subagent/archive hooks; none are needed to
 * drive a crawler turn.
 *
 * @module @deepseek-ai/dsh-agent
 */

import type { Agent, AgentSession } from './types.ts'

/** Route fallback and output controls captured at creation. */
export interface AgentOptions {
  provider?: string
  model?: string
  maxTokens?: number
}

/** An agent's lifecycle state. */
export type AgentStatus = 'idle' | 'running' | 'stopped' | 'failed'

declare module './types.ts' {
  interface Agent {
    /** The live session this agent drives. */
    readonly session: AgentSession
    /** The current lifecycle state, mirrored on every `agent/status`. */
    readonly status: AgentStatus
    /** Route fallback and output controls. */
    readonly options: AgentOptions
    /** Queue one user message and wake the driver. */
    send(text: string): Promise<void>
    /** Queue context for the next wake without driving. */
    inject(text: string): void
    /** Abort the active turn. */
    cancel(): void
  }
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /** An agent finished initialization and entered the registry. @mode emit */
    'agent/created'(agent: Agent): void
    /** An agent's lifecycle state changed. @mode emit */
    'agent/status'(agent: Agent, status: AgentStatus): void
    /** A turn or step failed. @mode emit */
    'agent/error'(agent: Agent, error: unknown): void
  }
}
