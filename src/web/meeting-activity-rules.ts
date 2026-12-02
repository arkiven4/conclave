import type { ActivityCall, ActivityEvent, ActivityStep } from '../types/meeting-activity.js';

export const ACTIVITY_CAP = 80;
const CALL_CAP = 30;

export function stepKind(command: string): ActivityStep | undefined {
  if (
    /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|^(?:npx\s+)?(?:vitest|jest|pytest)\b|^(?:go test|cargo test|node --test|python3? -m pytest)\b/.test(
      command
    )
  )
    return 'Testing';
  if (/^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build\b|^(?:make|cargo build|go build|tsc)\b/.test(command))
    return 'Building';
  if (/^(?:npm|pnpm|yarn|bun|pip|pip3|apt|brew|cargo)\s+(?:install|add|ci)\b/.test(command)) return 'Installing';
  if (/^(?:rm|rmdir|unlink)\b/.test(command)) return 'Deleting';
  return undefined;
}

export function activityFlags(calls: ActivityCall[], lastAt: number | undefined, busy: boolean, now: number) {
  const active = busy
    ? calls
        .slice()
        .reverse()
        .find((c) => c.running && c.end === undefined)
    : undefined;
  const signature = (c: ActivityCall) =>
    c.detail && !c.detail.includes('[REDACTED') ? c.name + '\n' + c.detail : undefined;
  const recent = calls.slice(-4).map(signature);
  const last = calls.at(-1);
  return {
    active,
    long: !!active && now - active.at > 60_000,
    quiet: busy && lastAt !== undefined && now - lastAt >= 180_000,
    failed: last?.ok === false,
    repeated: recent.length >= 3 && !!recent.at(-1) && recent.slice(-3).every((value) => value === recent.at(-1)),
    loop:
      recent.length === 4 &&
      !!recent[0] &&
      !!recent[1] &&
      recent[0] !== recent[1] &&
      recent[0] === recent[2] &&
      recent[1] === recent[3],
  };
}

type Say = Extract<ActivityEvent, { kind: 'say' }>;

export class ActivityBuffer {
  private ring = new Map<string, ActivityEvent>();
  private calls = new Map<string, ActivityCall>();
  private counts = new Map<string, number>();
  private tokens?: number;
  private model?: { at: number; value: string };
  private context?: { at: number; value: number };
  private prompt?: Say;
  private thought?: Say;
  private latestTest?: { at: number; call: string; ok?: boolean };
  private failure?: { at: number; call: string };
  private lastAt?: number;

  add(key: string, event: ActivityEvent) {
    const previous = this.ring.get(key);
    if (previous && (event.kind !== 'usage' || event.at < previous.at)) return;
    this.ring.set(
      key,
      event.kind === 'result'
        ? { ...event, output: undefined }
        : event.kind === 'tool'
          ? { ...event, screen: undefined }
          : event
    );
    if (this.ring.size > ACTIVITY_CAP) this.ring.delete(this.ring.keys().next().value!);
    this.lastAt = Math.max(this.lastAt ?? 0, event.at);

    switch (event.kind) {
      case 'tool': {
        if (this.calls.has(event.call)) break;
        this.calls.set(event.call, { ...event });
        if (this.calls.size > CALL_CAP) this.calls.delete(this.calls.keys().next().value!);
        if (this.counts.size < ACTIVITY_CAP || this.counts.has(event.name))
          this.counts.set(event.name, (this.counts.get(event.name) ?? 0) + 1);
        break;
      }
      case 'result': {
        const call = this.calls.get(event.call);
        if (!call) break;
        call.end ??= Math.max(call.at, event.at);
        call.ok = event.ok ?? call.ok;
        if (call.screen?.kind === 'terminal' && event.output) call.output = event.output;
        if (call.testCommand && call.at >= (this.latestTest?.at ?? 0)) {
          const ok =
            event.exitCode !== undefined
              ? event.exitCode === 0
              : call.call === this.latestTest?.call
                ? this.latestTest.ok
                : undefined;
          this.latestTest = { at: call.at, call: call.call, ok };
        }
        if (event.ok === false && event.at >= (this.failure?.at ?? 0))
          this.failure = { at: event.at, call: event.call };
        break;
      }
      case 'usage':
        if (event.tokens !== undefined)
          this.tokens = (this.tokens ?? 0) + event.tokens - (previous?.kind === 'usage' ? (previous.tokens ?? 0) : 0);
        if (event.model && event.at >= (this.model?.at ?? 0)) this.model = { at: event.at, value: event.model };
        if (event.context !== undefined && event.at >= (this.context?.at ?? 0))
          this.context = { at: event.at, value: event.context };
        break;
      case 'say':
        if (event.role === 'user' && event.at >= (this.prompt?.at ?? 0)) this.prompt = event;
        if (event.role === 'thought' && event.at >= (this.thought?.at ?? 0)) this.thought = event;
        break;
    }
  }

  snapshot(busy: boolean, now: number) {
    const events = [...this.ring.values()].sort((a, b) => a.at - b.at);
    const calls = [...this.calls.values()].sort((a, b) => a.at - b.at);
    const liveCalls = calls.filter((c) => c.end !== undefined || c.at >= (this.prompt?.at ?? 0));
    return {
      events,
      calls,
      counts: Object.fromEntries(this.counts),
      prompt: this.prompt?.text,
      thought: this.thought && this.thought.at >= (this.prompt?.at ?? 0) ? this.thought.text : undefined,
      tokens: this.tokens,
      model: this.model?.value,
      context: this.context?.value,
      test: this.latestTest?.ok,
      failure: this.failure,
      ...activityFlags(liveCalls, this.lastAt, busy, now),
    };
  }
}
