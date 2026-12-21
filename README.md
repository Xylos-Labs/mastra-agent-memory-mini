# mastra-agent-memory-mini

Created by Umesh Tharuka Malaviarachchi at Xylos Labs.

Mastra storage and tools for [agent-memory-mini](https://github.com/Xylos-Labs/agent-memory-mini):
local-first JSONL memory, no server or API key.

## Install

```bash
npm install mastra-agent-memory-mini @mastra/core @mastra/memory zod
```

## Storage adapter

`AgentMemoryStorage` implements the Mastra memory storage domain (threads,
messages, resources incl. working memory) over a local JSONL file. Compose it
into a `MastraCompositeStore` and pass that as `storage`:

```ts
import { Mastra } from '@mastra/core';
import { Memory } from '@mastra/memory';
import { Agent } from '@mastra/core/agent';
import { createAgentMemoryStore } from 'mastra-agent-memory-mini';

const storage = createAgentMemoryStore({ path: './agent-memory-mastra.jsonl' });

export const mastra = new Mastra({ storage });

export const agent = new Agent({
  name: 'assistant',
  instructions: 'You are a helpful assistant.',
  model: 'openai/gpt-5-mini',
  memory: new Memory({ storage, options: { lastMessages: 10 } }),
});
```

Or wire the domain yourself:

```ts
import { MastraCompositeStore } from '@mastra/core/storage';
import { AgentMemoryStorage } from 'mastra-agent-memory-mini';

const storage = new MastraCompositeStore({
  id: 'agent-memory-mini',
  domains: { memory: new AgentMemoryStorage({ path: './memory.jsonl' }) },
});
```

## Remember and recall tools

```ts
import { createAgentMemoryTools } from 'mastra-agent-memory-mini';

const { rememberTool, recallTool } = createAgentMemoryTools({
  path: './agent-memory.jsonl',
  session: 'default',
});

// pass tools: { rememberTool, recallTool } to your Agent
```

Notes use the agent-memory-mini JSONL format
(`id`, `timestamp`, `recorded_at`, `session`, `text`, `tags`), so a file
written here can be read by the Python CLI and vice versa:

```bash
pip install agent-memory-mini
agent-memory --store ./agent-memory.jsonl recall "staging database"
```

## Honest limits

- Single-process use: no cross-process locking, whole-file reads. Suits
  local-first and small deployments, not high-volume production. Use a
  database adapter (LibSQL, Postgres) there.
- No observational memory, pending signals, run fencing, or vector/semantic
  recall in the storage domain. Semantic recall still needs a vector store
  and embedder configured on `Memory`.
- Tool recall is keyword scoring, not the Python package's BM25, semantic,
  or memory-graph ranking.
- Encrypted agent-memory-mini stores are not supported; plain JSONL only.
- Keep the Mastra storage file separate from your notes file unless you want
  `mastra-*` records mixed into it.

## License

MIT. Created by Umesh Tharuka Malaviarachchi at Xylos Labs.
