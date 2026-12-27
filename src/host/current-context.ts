/**
 * Read-only, model-facing identity discovery through DSH's public native tool seam.
 * This is not an MCP tool: only the host's per-execution Agent supplies identity.
 * No process-start environment, session enumeration, file IO or model request is used.
 */
import { isAbsolute } from 'node:path';

/**
 * Exact public defineTool option shape used here. The host entry explicitly
 * supplies the real SDK factory, or the bounded public-definition fallback below.
 * Neither path invents a registry or silently loads an undeclared dependency.
 */
export interface CurrentContextToolOptions {
  name: string;
  description: string;
  parameters: Record<string, never>;
  output: {
    schema: { type: 'json' };
    render(args: unknown, value: unknown): Array<{ type: 'text'; text: string }>;
  };
  isConcurrencySafe(): boolean;
  execute(args: unknown, exec: unknown): CurrentContextResult;
}
export type CurrentContextToolFactory<T> = (options: CurrentContextToolOptions) => T;

export const CURRENT_CONTEXT_TOOL_NAME = 'swarmops_current_context';

export type CurrentContextResult = {
  schema: 'swarmops.current-context/1';
  ok: boolean;
  state: 'observed' | 'unverifiable';
  sessionId: string | null;
  cwd: string | null;
  source: 'exec.agent.session';
  reason: string;
  limitations: string[];
};

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
const nonempty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && !/[\0\r\n]/.test(value);

/** Project only this invocation's public Agent/Session fields; never cache an identity. */
export function readCurrentContext(invocation: unknown): CurrentContextResult {
  const result = (sessionId: string | null, cwd: string | null, reason: string): CurrentContextResult => ({
    schema: 'swarmops.current-context/1',
    ok: sessionId !== null && cwd !== null,
    state: sessionId !== null && cwd !== null ? 'observed' : 'unverifiable',
    sessionId,
    cwd,
    source: 'exec.agent.session',
    reason,
    limitations: [
      'Native per-tool Agent/Session observation only; this does not authenticate a subsequent MCP caller.',
      'No model intent is inferred from requestHeader; resolve this exact session through sessionList next/lastUsed.',
    ],
  });
  try {
    const agent = asRecord(asRecord(invocation)?.['agent']);
    const session = asRecord(agent?.['session']);
    const header = asRecord(session?.['header']);
    if (agent === undefined || session === undefined || header === undefined) {
      return result(null, null, 'Native invocation has no Agent-backed Session header; current context is unverifiable.');
    }
    const id = session['id'];
    if (!nonempty(id) || header['id'] !== id || (agent['id'] !== undefined && agent['id'] !== id)) {
      return result(null, null, 'Native Agent/Session/header identity is missing or inconsistent; no fallback identity was selected.');
    }
    const cwd = header['cwd'];
    if (!nonempty(cwd) || !isAbsolute(cwd)) {
      return result(null, null, 'Native Session header has no absolute cwd; current context is unverifiable.');
    }
    return result(id, cwd, 'Observed this native tool execution\'s Agent Session id and header cwd.');
  } catch {
    // Never echo host errors, request configuration, credentials, or arbitrary context fields.
    return result(null, null, 'Native invocation context could not be read; no environment or session-list fallback was used.');
  }
}

const emptyArguments = (args: unknown): boolean => asRecord(args) !== undefined && Reflect.ownKeys(args as object).length === 0;
function requireEmptyArguments(args: unknown): void {
  if (emptyArguments(args)) return;
  const error = new TypeError('INVALID_ARGS: swarmops_current_context accepts only an empty argument object.');
  error.name = 'ToolArgsError';
  Object.defineProperty(error, 'code', { value: 'INVALID_ARGS' });
  throw error;
}

/** Normalize only our own public ToolDefinition; never modify the host registry or SDK. */
function normalizeCurrentContextDefinition<T>(definition: T): T {
  const parameters = asRecord(asRecord(definition)?.['parameters']);
  if (parameters?.['type'] !== 'object' || asRecord(parameters['properties']) === undefined
    || Reflect.ownKeys(parameters['properties'] as object).length !== 0) {
    throw new TypeError('The public dsh-tools factory did not provide an empty object parameter schema.');
  }
  parameters['additionalProperties'] = false;
  return definition;
}

export interface CurrentContextPublicDefinition {
  name: string;
  description: string;
  parameters: { type: 'object'; properties: Record<string, never>; additionalProperties: false };
  output: { schema: Record<string, never>; render(args: unknown, value: unknown): Array<{ type: 'text'; text: string }> };
  isConcurrencySafe(args: unknown): boolean;
  execute(args: unknown, exec: unknown): Promise<CurrentContextResult>;
}

/**
 * Plain public ToolDefinition accepted by the host registry: no defineTool call,
 * private hooks or branded registry instances. This is deliberately ONLY the
 * zero-argument JSON-output option subset above, not a replacement SDK.
 * The defineTool DSL's {type:'json'} becomes the canonical JSON Schema {}.
 */
export function fallbackToolFactory<T = CurrentContextPublicDefinition>(options: CurrentContextToolOptions): T {
  if (Reflect.ownKeys(options.parameters).length !== 0 || options.output.schema.type !== 'json') {
    throw new TypeError('Current-context fallback supports only empty parameters and JSON output.');
  }
  const definition: CurrentContextPublicDefinition = {
    name: options.name,
    description: options.description,
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: {},
      render: (args, value) => options.output.render(args, value),
    },
    isConcurrencySafe: args => emptyArguments(args) && options.isConcurrencySafe(),
    async execute(args, exec) {
      requireEmptyArguments(args);
      return options.execute(args, exec);
    },
  };
  return normalizeCurrentContextDefinition(definition) as unknown as T;
}

/** Zero business parameters; both the public schema and execution body reject extras. */
export function createCurrentContextTool<T>(defineTool: CurrentContextToolFactory<T>): T {
  if (typeof defineTool !== 'function') throw new TypeError('The host public dsh-tools defineTool factory is required.');
  const definition = defineTool({
    name: CURRENT_CONTEXT_TOOL_NAME,
    description: 'Read the calling DSH conversation\'s sessionId and absolute cwd from this native tool execution. Call with {} before SwarmOps sessionFirstRunCheck; do not ask the user to copy a session ID. Read-only, no file access and no model invocation. If native context is unavailable, reports unverifiable instead of guessing another session.',
    parameters: {},
    output: {
      schema: { type: 'json' },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    isConcurrencySafe: () => true,
    execute(args, exec) {
      // Defense in depth: no SDK may silently turn identity-bearing arguments into authority.
      requireEmptyArguments(args);
      return readCurrentContext(exec);
    },
  });
  // dsh-tools 0.2.0-rc.2 omits additionalProperties on parameters:{}.
  // Both factories use the exact same normalization and business execution body.
  return normalizeCurrentContextDefinition(definition);
}

/** Synchronous host registration; the exact native disposer is returned to the caller. */
export function registerCurrentContextTool<T>(
  ctx: { tools: { register(definition: T): () => void } },
  defineTool: CurrentContextToolFactory<T>,
): () => void {
  return ctx.tools.register(createCurrentContextTool(defineTool));
}
