/**
 * Minimal JSONL note store, format-compatible with agent-memory-mini (Python).
 *
 * A note line looks like:
 * {"id":"a1b2c3d4","timestamp":"...","recorded_at":"...","session":"default",
 *  "text":"...","tags":["x"]}
 *
 * Notes written here can be read by the Python CLI (`agent-memory recall`)
 * when both point at the same file, and vice versa. This is a plain,
 * unencrypted store: encrypted agent-memory-mini stores are not supported.
 */
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';

export interface Note {
  id: string;
  timestamp: string;
  recorded_at: string;
  session: string;
  text: string;
  tags: string[];
  links?: string[];
  [key: string]: unknown;
}

export type JsonRecord = Record<string, unknown>;

export function normalizeTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const out = new Set<string>();
  for (const tag of tags) {
    if (typeof tag === 'string' && tag.trim()) out.add(tag.trim().toLowerCase());
  }
  return [...out].sort();
}

function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

export class JsonlStore {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  async readAll(): Promise<JsonRecord[]> {
    let text: string;
    try {
      text = await readFile(this.path, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const records: JsonRecord[] = [];
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      records.push(JSON.parse(trimmed) as JsonRecord);
    }
    return records;
  }

  async appendRecord(record: JsonRecord): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await appendFile(this.path, JSON.stringify(record) + '\n', 'utf8');
  }

  async rewrite(records: JsonRecord[]): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(
      this.path,
      records.map((r) => JSON.stringify(r) + '\n').join(''),
      'utf8',
    );
  }

  async remember(
    text: string,
    options: { tags?: string[]; session?: string } = {},
  ): Promise<Note> {
    const cleaned = (text ?? '').trim();
    if (!cleaned) throw new Error('note text must not be empty');
    const now = new Date().toISOString();
    const note: Note = {
      id: randomBytes(4).toString('hex'),
      timestamp: now,
      recorded_at: now,
      session: options.session || 'default',
      text: cleaned,
      tags: normalizeTags(options.tags),
    };
    await this.appendRecord(note);
    return note;
  }

  async notes(): Promise<Note[]> {
    const records = await this.readAll();
    return records.filter(
      (r): r is Note =>
        typeof r.text === 'string' &&
        r.text.length > 0 &&
        typeof r.id === 'string' &&
        !String(r.kind ?? '').startsWith('mastra-'),
    );
  }

  /**
   * Keyword recall: term-frequency overlap between query and note text/tags,
   * newest first on ties. This is a small local scorer, not embeddings and
   * not the Python package's BM25/semantic/graph ranking.
   */
  async recall(
    query: string,
    options: { limit?: number; session?: string } = {},
  ): Promise<Note[]> {
    const limit = options.limit ?? 5;
    const terms = new Set(tokenize(query ?? ''));
    let notes = await this.notes();
    if (options.session) notes = notes.filter((n) => n.session === options.session);
    if (terms.size === 0) return notes.slice(-limit).reverse();
    const scored = notes
      .map((note) => {
        const words = tokenize(note.text + ' ' + normalizeTags(note.tags).join(' '));
        let score = 0;
        for (const word of words) if (terms.has(word)) score += 1;
        return { note, score };
      })
      .filter((entry) => entry.score > 0)
      .sort(
        (a, b) =>
          b.score - a.score ||
          String(b.note.recorded_at).localeCompare(String(a.note.recorded_at)),
      );
    return scored.slice(0, limit).map((entry) => entry.note);
  }
}
