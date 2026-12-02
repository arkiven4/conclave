export type ActivityStep = 'Testing' | 'Building' | 'Installing' | 'Deleting';
type Timed = { at: number };
type ScreenPreview =
  | { kind: 'terminal' }
  | { kind: 'editor'; file?: string; text?: string; patch?: string }
  | { kind: 'tasks'; items: { title: string; status: string }[] };

export type ActivityEvent = Timed &
  (
    | { kind: 'say'; role: 'user' | 'assistant' | 'thought'; text: string }
    | {
        kind: 'tool';
        call: string;
        name: string;
        detail?: string;
        step?: ActivityStep;
        running: boolean;
        testCommand?: boolean;
        screen?: ScreenPreview;
      }
    | { kind: 'result'; call: string; ok?: boolean; exitCode?: number; output?: string }
    | { kind: 'usage'; tokens?: number; model?: string; context?: number }
  );

export type ActivityCall = Extract<ActivityEvent, { kind: 'tool' }> & {
  end?: number;
  ok?: boolean;
  output?: string;
};
