/**
 * Agent domain types and event vocabulary. Runtime wiring — the Cordis
 * service, live registry, and agent factory — is intentionally omitted from
 * this reference copy.
 *
 * @module @deepseek-ai/dsh-agent
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionEvent, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { Agent } from './types.ts'
import type { AgentOptions } from './runtime-types.ts'

export * from './runtime-types.ts'
export * from './types.ts'
export { AgentModel, modelSelectionProjectionDefinition, installModelSelection } from './model-selection.ts'
export type { ModelSelectionProjectionState } from './model-selection.ts'
export type * from './projection.ts'
export * from './consumed-work.ts'
export { agentCarrier, agentEvents, assembleContextFor, emitAgentEvent } from './dispatch.ts'
export type { AgentEventDispatch, AgentSubjectEvent } from './dispatch.ts'

/**
 * Synchronous finalizer returned by unpublished Agent setup when its
 * contributions need validation at the exact publication commit point.
 */
export interface AgentSetupCommit {
  /**
   * Validate and commit the prepared setup immediately before publication.
   * @throws when publication must roll the unpublished Agent back.
   */
  commit(): void
}

/**
 * Compose an unpublished Agent scope and optionally return its publication commit.
 * @param agentCtx - unpublished Agent scope.
 * @param agent - unpublished Agent being composed.
 * @returns an optional synchronous commit invoked after setup awaits settle and immediately before publication.
 */
export type AgentSetup = (
  agentCtx: Context,
  agent: Agent,
) => AgentSetupCommit | Promise<AgentSetupCommit | void> | void

/**
 * Options for creating an agent. The caller supplies the single live
 * `sessionId` shared by the agent and session log (e.g. an ACP-generated id),
 * plus optional session metadata (the validated `cwd`, fork lineage); creation
 * uses that identity.
 */
export interface CreateAgentOptions {
  /** The live agent/session identity. */
  readonly sessionId: SessionId
  /**
   * Session creation metadata: validated absolute `cwd`, `parentSession`
   * fork lineage, the `isSeeded` fork marker, the coarse `origin`
   * classification, and the `delegationDepth` recursion budget. Mirrors the
   * `cwd`/`parentSession`/`isSeeded`/`origin`/`delegationDepth` fields of
   * {@link CreateSessionOptions.meta} in dsh-session (the internal-only
   * `createdAt`, used when reconstructing a persisted session, is deliberately
   * excluded — a creation caller never sets it). This is durable session data,
   * so the session boundary validates and snapshots it before asynchronous
   * setup begins.
   */
  readonly meta?: {
    readonly cwd?: string
    readonly parentSession?: SessionId
    readonly isSeeded?: boolean
    readonly origin?: 'subagent'
    readonly delegationDepth?: number
    readonly agentPreset?: string
  }
  /** Exact fork-inherited prefix length when the session metadata sets `isSeeded`. */
  readonly inheritedEventCount?: SessionLogOffset
  /**
   * Initial replay/fork history, contiguous from seq 0 with lossless-JSON data.
   * A fork supplies an exact parent prefix, its inherited marker, and closers
   * for the open tail. Previously closed steps and turns remain unchanged.
   * Creation validates and snapshots the seed before publication.
   */
  readonly seed?: readonly SessionEvent[]
  /** Route fallback and output controls; see {@link AgentOptions} for live accessor semantics. */
  readonly agentOptions?: AgentOptions
  /** Optional creation-only cancellation signal; detached before the returned handle becomes visible. */
  readonly signal?: AbortSignal
  /**
   * Creation-time composition of the agent's scoped world. Creation awaits
   * setup after minting `agentCtx`, entering the SessionStore, and completing
   * `session/created`. The Session accepts live events during setup; the Agent
   * remains unpublished until setup completes. Agent creation is announced
   * after setup. Setup may return an {@link AgentSetupCommit}; creation invokes
   * its synchronous `commit()` after every setup await settles and immediately
   * before publication. This lets mutable provisioning
   * revalidate at the exact publication boundary. Everything registered through
   * `agentCtx` (scoped tools, prompt sections/variables, `restrict()`,
   * listeners, awaited child plugins) exists before `agent/created`, and the
   * first prompt assembly. A setup throw/rejection, commit throw, or owner
   * disposal rolls the scope back without announcing Agent creation. Already
   * committed Session events remain stored.
   *
   * **Setup composes, it never drives**: the callback is trusted same-process
   * code and receives the full scoped context, so this is a contract rather
   * than a runtime restriction. Drive the agent only after creation resolves.
   */
  readonly setup?: AgentSetup
}

/**
 * Options for resuming an agent on a persisted session.
 */
export interface ResumeAgentOptions {
  /** The persisted session id to load and use as the live agent/session identity. */
  readonly resumeSessionId: SessionId
  /** Route fallback and output controls; see {@link AgentOptions} for live accessor semantics. */
  readonly agentOptions?: AgentOptions
  /** Optional creation-only cancellation signal for persistence load/setup; detached before return. */
  readonly signal?: AbortSignal
  /**
   * Resume-time composition of the agent's fresh scoped world. Persistence is
   * loaded first; resume then enters and announces the reconstructed Session
   * and awaits setup in the fresh `agentCtx` before registering the Agent. The
   * callback has the same trusted composition-only contract and optional
   * synchronous publication commit as {@link CreateAgentOptions.setup}: all
   * registrations exist before Agent creation is announced, and rejection,
   * commit failure, or owner disposal unwinds the transaction while preserving
   * pending inbox input.
   */
  readonly setup?: AgentSetup
}

/**
 * An owned agent plus its disposer. The disposer is a CAPABILITY: among
 * consumers, only the holder can tear this agent down. `dispose()` stops the
 * loop, awaits its exit, unregisters the agent, removes its session from the
 * store, and finally unwinds its scoped world.
 */
export interface AgentHandle {
  agent: Agent
  dispose(): Promise<void>
}
