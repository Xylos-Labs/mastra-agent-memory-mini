/**
 * Remember/recall tools for Mastra agents, backed by the JSONL note store.
 * Notes use the agent-memory-mini format, so the Python CLI can read them.
 */
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { JsonlStore } from './store.js';

export interface AgentMemoryToolsConfig {
  /** JSONL file path. Defaults to `./agent-memory.jsonl`. */
  path?: string;
  session?: string;
}

export function createAgentMemoryTools(config: AgentMemoryToolsConfig = {}) {
  const store = new JsonlStore(config.path ?? './agent-memory.jsonl');
  const session = config.session;

  const rememberTool = createTool({
    id: 'agent-memory-remember',
    description:
      'Save a note to long-term local memory so it can be recalled in later conversations.',
    inputSchema: z.object({
      text: z.string().describe('The note text to remember'),
      tags: z.array(z.string()).optional().describe('Optional tags for the note'),
    }),
    outputSchema: z.object({ id: z.string(), text: z.string() }),
    execute: async ({ text, tags }) => {
      const note = await store.remember(text, { tags, session });
      return { id: note.id, text: note.text };
    },
  });

  const recallTool = createTool({
    id: 'agent-memory-recall',
    description:
      'Recall notes from long-term local memory matching a keyword query.',
    inputSchema: z.object({
      query: z.string().describe('Keywords to search memory for'),
      limit: z.number().int().positive().max(50).optional(),
    }),
    outputSchema: z.object({
      notes: z.array(
        z.object({
          id: z.string(),
          text: z.string(),
          tags: z.array(z.string()),
          session: z.string(),
        }),
      ),
    }),
    execute: async ({ query, limit }) => {
      const notes = await store.recall(query, { limit: limit ?? 5, session });
      return {
        notes: notes.map((n) => ({
          id: n.id,
          text: n.text,
          tags: n.tags ?? [],
          session: n.session,
        })),
      };
    },
  });

  return { rememberTool, recallTool, store };
}
