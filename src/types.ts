export const KINDS = ['cli', 'script', 'system', 'skill', 'dashboard', 'task'] as const;
export type Kind = (typeof KINDS)[number];

export type InputSpec = { type: 'string' | 'number' | 'boolean'; required?: boolean; description?: string };

export type Entry = {
  name: string;
  summary: string;
  keywords: string[];
  kind: Kind;
  run?: string;
  inputs: Record<string, InputSpec>;
  host: string;
  owner?: string;
  updated?: string;
  body: string;
  file: string;
};

export type LoadError = { file: string; message: string };
export type Catalog = { dir: string; entries: Entry[]; errors: LoadError[] };
