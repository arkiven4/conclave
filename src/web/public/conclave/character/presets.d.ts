export type CharacterPart =
  | 'base'
  | 'shape'
  | 'skin'
  | 'hair'
  | 'eyes'
  | 'outfit'
  | 'pal'
  | 'ears'
  | 'head'
  | 'face'
  | 'back'
  | 'room'
  | 'd1'
  | 'd2'
  | 'd3';
export type CharacterRecipe = Record<CharacterPart, string>;
export const PRESETS: Record<CharacterPart, string[]>;
export const HAIR: Record<string, string[]>;
export function randomRecipe(base?: string, random?: () => number): CharacterRecipe;
export function recipeForId(id: string): CharacterRecipe;
