import type { Meeting } from '../../../agents/meeting-store.js';

export function buildReplay(meeting: Meeting): {
  duration: number;
  participants: string[];
};
