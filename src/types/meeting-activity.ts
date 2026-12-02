export type ActivityStep = 'Testing' | 'Building' | 'Installing' | 'Deleting';
type Timed = { at: number };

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
      }
    | { kind: 'result'; call: string; ok?: boolean; exitCode?: number }
    | { kind: 'usage'; tokens?: number; model?: string; context?: number }
  );

export type ActivityCall = Extract<ActivityEvent, { kind: 'tool' }> & {
  end?: number;
  ok?: boolean;
};
