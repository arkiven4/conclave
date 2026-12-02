import { stripVTControlCharacters } from 'node:util';
import { redactSecrets } from '../agents/text-safety.js';
import { codexContentText, codexMessageFromLine, isCodexInjectedContext } from '../codex-rollout-format.js';
import type { ActivityEvent } from '../types/meeting-activity.js';
import { stepKind } from './meeting-activity-rules.js';

const TEXT_LIMIT = 1200;
const TOOL_NAMES = /^(?:bash|shell|exec_command|run_command|terminal)$/i;
export const record = (x: unknown): Record<string, unknown> =>
  x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
export const array = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const string = (x: unknown) => (typeof x === 'string' && x ? x : undefined);
const numeric = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : undefined);
export const timestamp = (x: unknown) => numeric(x) ?? (typeof x === 'string' ? Date.parse(x) : NaN);
const redacted = (text: string) => redactSecrets(stripVTControlCharacters(text));
export const safeText = (x: unknown, max = TEXT_LIMIT) =>
  typeof x === 'string' ? redacted(x).trim().slice(0, max) || undefined : undefined;

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

type RowEvent = { event: ActivityEvent; key?: string };
type Emit = (event: ActivityEvent, key?: string) => void;
type Role = Extract<ActivityEvent, { kind: 'say' }>['role'];

function say(emit: Emit, at: number, role: Role, raw: unknown) {
  const text = safeText(raw);
  if (text) emit({ kind: 'say', at, role, text });
}

function usage(emit: Emit, at: number, parts: unknown[], rawModel?: unknown, context?: number, key?: string) {
  const reported = parts.map(numeric).filter((n) => n !== undefined);
  const tokens = reported.length ? reported.reduce((sum, n) => sum + n, 0) : undefined;
  const model = safeText(rawModel, 100);
  if (tokens !== undefined || model || context !== undefined) emit({ kind: 'usage', at, tokens, model, context }, key);
}

function tool(emit: Emit, at: number, rawId: unknown, rawName: unknown, rawInput: unknown, running = true) {
  const call = safeText(rawId, 160);
  const name = safeText(rawName, 100);
  if (!call || !name) return;
  const input = record(typeof rawInput === 'string' ? parseJson(rawInput) : rawInput);
  const rawCommand = string(input.command ?? input.CommandLine ?? input.cmd);
  const command = safeText(rawCommand, 400);
  const detail =
    command ?? safeText(input.file_path ?? input.filePath ?? input.path ?? input.pattern ?? input.query, 400);
  const step = command && TOOL_NAMES.test(name) ? stepKind(command) : undefined;
  const testCommand = step === 'Testing' && rawCommand && !/[;&|\n]/.test(rawCommand.trim());
  const screen =
    command && TOOL_NAMES.test(name) ? { kind: 'terminal' as const } : screenPreview(name, input, rawInput);
  emit(
    { kind: 'tool', at, call, name, detail, step, running, testCommand: testCommand || undefined, screen },
    `tool:${call}`
  );
}

function screenPreview(name: string, input: Record<string, unknown>, raw: unknown) {
  if (/^(?:update_plan|todo_?write)$/i.test(name)) {
    const items = array(input.plan ?? input.todos)
      .slice(0, 20)
      .flatMap((entry) => {
        const item = record(entry);
        const title = safeText(item.step ?? item.content, 180);
        const status = safeText(item.status, 32);
        return title ? [{ title, status: status ?? 'pending' }] : [];
      });
    return { kind: 'tasks' as const, items };
  }
  if (!/^(?:apply_patch|(?:multi)?edit|edit_file|replace_file_content|write(?:_file)?)$/i.test(name)) return;
  const file = safeText(input.file_path ?? input.filePath ?? input.path ?? input.TargetFile, 400);
  const rawPatch =
    input.patch ??
    input.patchText ??
    input.diff ??
    (typeof raw === 'string' && raw.startsWith('*** Begin Patch') ? raw : undefined);
  const patch = safeText(rawPatch, 4000);
  const edits = array(input.edits).length ? array(input.edits).slice(0, 10).map(record) : [input];
  const changes = edits.flatMap((edit) => {
    const before = edit.old_string ?? edit.oldString ?? edit.TargetContent;
    const after = edit.new_string ?? edit.newString ?? edit.ReplacementContent;
    return typeof before === 'string' && typeof after === 'string'
      ? [...before.split('\n').map((line) => '-' + line), ...after.split('\n').map((line) => '+' + line)]
      : [];
  });
  const content = string(input.content ?? input.CodeContent);
  const text = content && redacted(content).slice(0, 4000);
  if (file || patch || text)
    return { kind: 'editor' as const, file, patch: patch ?? safeText(changes.join('\n'), 4000), text };
  return undefined;
}

function result(emit: Emit, at: number, rawId: unknown, ok?: boolean, exitCode?: number, rawOutput?: unknown) {
  const call = safeText(rawId, 160);
  if (!call) return;
  const clean = redacted(codexContentText(rawOutput)).trimEnd();
  const output = clean.length > 4000 ? clean.slice(0, 2000) + '\n…\n' + clean.slice(-1990) : clean || undefined;
  emit(
    {
      kind: 'result',
      at,
      call,
      ok: ok === false ? false : exitCode !== undefined ? exitCode === 0 : ok,
      exitCode,
      output,
    },
    `result:${call}:${ok}:${exitCode}${output ? ':output' : ''}`
  );
}

function parseClaude(row: Record<string, unknown>, emit: Emit) {
  const at = timestamp(row.timestamp);
  const m = record(row.message);
  if (row.isSidechain || row.isMeta || (row.type !== 'user' && row.type !== 'assistant')) return;
  if (typeof m.content === 'string') say(emit, at, row.type, m.content);
  for (const block of array(m.content).map(record)) {
    if (block.type === 'text') say(emit, at, row.type, block.text);
    if (block.type === 'thinking' && row.type === 'assistant') say(emit, at, 'thought', block.thinking);
    if (block.type === 'tool_use') tool(emit, at, block.id, block.name, block.input);
    if (block.type === 'tool_result') {
      const output = codexContentText(block.content);
      const toolData = record(row.toolUseResult);
      const exitLine = block.is_error === true ? /^Exit code (\d+)\b/.exec(output) : null;
      const exit = numeric(toolData.exitCode) ?? (exitLine ? Number(exitLine[1]) : undefined);
      const shellSucceeded =
        block.is_error !== true &&
        typeof toolData.stdout === 'string' &&
        typeof toolData.stderr === 'string' &&
        toolData.interrupted === false;
      result(
        emit,
        at,
        block.tool_use_id,
        block.is_error === true || toolData.interrupted === true ? false : block.is_error === false ? true : undefined,
        exit ?? (shellSucceeded ? 0 : undefined),
        output || [toolData.stdout, toolData.stderr].filter((part) => typeof part === 'string').join('\n')
      );
    }
  }
  if (row.type === 'assistant') {
    const u = record(m.usage);
    usage(
      emit,
      at,
      [u.input_tokens, u.output_tokens, u.cache_creation_input_tokens, u.cache_read_input_tokens],
      m.model,
      undefined,
      string(m.id) && `usage:${m.id}`
    );
  }
}

function parseCodex(row: Record<string, unknown>, emit: Emit) {
  const at = timestamp(row.timestamp);
  const p = record(row.payload);
  const message = codexMessageFromLine(row);
  if (message && (message.shape !== 'response' || (message.role === 'user' && !isCodexInjectedContext(message.text)))) {
    say(emit, at, message.role, message.text);
  }
  if (row.type === 'turn_context') usage(emit, at, [], p.model);
  if (row.type === 'response_item') {
    if (p.type === 'reasoning') say(emit, at, 'thought', codexContentText(p.summary) || codexContentText(p.content));
    if (p.type === 'function_call' || p.type === 'custom_tool_call')
      tool(emit, at, p.call_id, p.name, p.arguments ?? p.input);
    if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
      const output = codexContentText(p.output);
      const exit = /^Chunk ID: [^\n]+\nWall time: [^\n]+\nProcess exited with code (-?\d+)(?:\n|$)/.exec(output);
      result(
        emit,
        at,
        p.call_id,
        p.is_error === true ? false : undefined,
        exit ? Number(exit[1]) : undefined,
        exit ? output.replace(/^[\s\S]*?\n(?:Final output|Output):\n/, '') : output
      );
    }
  }
  if (row.type !== 'event_msg') return;
  if (p.type === 'exec_command_end') {
    const exit = typeof p.exit_code === 'number' ? p.exit_code : undefined;
    result(emit, at, p.call_id, undefined, exit, p.aggregated_output || p.stdout || p.stderr);
  }
  if (p.type === 'token_count') {
    const info = record(p.info);
    const last = record(info.last_token_usage);
    const total = numeric(record(info.total_token_usage).total_tokens);
    const size = numeric(info.model_context_window);
    const input = numeric(last.input_tokens);
    const context = size && input !== undefined ? Math.min(100, (100 * input) / size) : undefined;
    usage(emit, at, [last.total_tokens], undefined, context, total === undefined ? undefined : `usage:${total}`);
  }
}

function parseAntigravity(row: Record<string, unknown>, emit: Emit) {
  const at = timestamp(row.created_at);
  if (row.type === 'USER_INPUT') say(emit, at, 'user', row.content);
  if (row.type === 'PLANNER_RESPONSE') {
    say(emit, at, 'assistant', row.content);
    say(emit, at, 'thought', row.thinking);
    usage(emit, at, [row.input_tokens, row.output_tokens], row.model);
    for (const [i, c] of array(row.tool_calls).map(record).entries()) {
      const id =
        c.id ?? c.tool_use_id ?? (numeric(row.step_index) !== undefined ? `${row.step_index}:${i}` : undefined);
      tool(emit, at, id, c.name, c.args ?? c.arguments ?? c.arguments_json, false);
    }
  }
  if (row.type === 'GENERIC' || row.type === 'TOOL_RESULT' || row.type === 'ERROR_MESSAGE') {
    const failed = row.type === 'ERROR_MESSAGE' || !!row.error || row.status === 'ERROR' || row.status === 'FAILED';
    const exit = numeric(row.exit_code ?? record(row.result).exit_code);
    result(
      emit,
      at,
      row.tool_use_id ?? row.tool_call_id,
      failed ? false : undefined,
      exit,
      record(row.result).output ?? (row.type === 'TOOL_RESULT' ? row.content : undefined)
    );
  }
}

function parseCopilot(row: Record<string, unknown>, emit: Emit) {
  const at = timestamp(row.timestamp);
  const d = record(row.data);
  if (row.agentId || d.parentToolCallId || d.agentId) return;
  if (row.type === 'user.message') say(emit, at, 'user', d.content);
  if (row.type === 'assistant.message') {
    say(emit, at, 'assistant', d.content);
    say(emit, at, 'thought', d.reasoningText);
  }
  if (row.type === 'tool.execution_start') tool(emit, at, d.toolCallId, d.toolName, d.arguments);
  if (row.type === 'tool.execution_complete') {
    const data = record(d.result);
    const exitCode = numeric(data.exitCode);
    const ok = d.success === false ? false : undefined;
    result(emit, at, d.toolCallId, ok, exitCode, data.content ?? data.output);
  }
  if (row.type === 'assistant.usage') usage(emit, at, [d.inputTokens, d.outputTokens], d.model);
  if (row.type === 'session.model_change') usage(emit, at, [], d.selectedModel);
}

export const jsonlFormats = {
  'claude-jsonl': parseClaude,
  'codex-rollout': parseCodex,
  'agy-jsonl': parseAntigravity,
  'copilot-jsonl': parseCopilot,
};
export type JsonlFormat = keyof typeof jsonlFormats;

export function activityRows(parse: (emit: Emit) => void): RowEvent[] {
  const out: RowEvent[] = [];
  parse((event, key) => {
    if (Number.isFinite(event.at) && out.length < 100) out.push({ event, key });
  });
  return out;
}

export function openCodeRow(row: Record<string, unknown>) {
  const data = record(parseJson(string(row.data) ?? ''));
  const message = record(parseJson(string(row.message) ?? ''));
  const times = record(data.time);
  const at = numeric(times.start ?? times.created) ?? timestamp(row.created);
  return activityRows((emit) => {
    if (row.source === 'message') {
      if (data.role !== 'assistant') return;
      const t = record(data.tokens);
      const cache = record(t.cache);
      usage(
        emit,
        numeric(times.completed) ?? at,
        numeric(t.total) !== undefined ? [t.total] : [t.input, t.output, t.reasoning, cache.read, cache.write],
        data.modelID,
        undefined,
        `usage:${row.id}`
      );
    } else if (data.type === 'text' || data.type === 'reasoning') {
      if (data.synthetic || (times.start !== undefined && times.end === undefined)) return;
      if (data.type === 'reasoning') say(emit, at, 'thought', data.text);
      else if (message.role === 'user' || message.role === 'assistant') say(emit, at, message.role, data.text);
    } else if (data.type === 'tool') {
      const state = record(data.state);
      const start = numeric(record(state.time).start);
      if (start === undefined) return;
      tool(emit, start, data.callID, data.tool, state.input);
      if (state.status === 'completed' || state.status === 'error') {
        const end = numeric(record(state.time).end) ?? timestamp(row.updated);
        const exit = numeric(record(state.metadata).exit);
        result(emit, end, data.callID, state.status === 'error' ? false : undefined, exit, state.output ?? state.error);
      }
    }
  });
}
