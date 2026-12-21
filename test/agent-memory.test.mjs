import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AgentMemoryStorage,
  JsonlStore,
  createAgentMemoryStore,
  createAgentMemoryTools,
} from '../dist/index.js';

async function tempPath(name) {
  const dir = await mkdtemp(join(tmpdir(), 'mastra-amm-'));
  return join(dir, name);
}

const msg = (id, text, createdAt, threadId = 't1', resourceId = 'r1') => ({
  id,
  role: 'user',
  createdAt: new Date(createdAt),
  threadId,
  resourceId,
  content: { format: 2, parts: [{ type: 'text', text }] },
});

test('note store roundtrip in agent-memory-mini format', async () => {
  const path = await tempPath('memory.jsonl');
  const store = new JsonlStore(path);
  const note = await store.remember('Login attempts limited to 3', {
    tags: ['Auth', ' auth '],
    session: 'work',
  });
  assert.match(note.id, /^[0-9a-f]{8}$/);
  assert.deepEqual(note.tags, ['auth']);
  await store.remember('Deploy on Fridays', { session: 'work' });

  const lines = (await readFile(path, 'utf8')).trim().split('\n');
  const parsed = JSON.parse(lines[0]);
  assert.equal(parsed.text, 'Login attempts limited to 3');
  assert.ok(parsed.timestamp && parsed.recorded_at && parsed.session === 'work');

  const hits = await store.recall('login attempts', { session: 'work' });
  assert.equal(hits[0].id, note.id);
  assert.equal((await store.recall('nonexistentword')).length, 0);
  await assert.rejects(() => store.remember('   '), /must not be empty/);
});

test('memory storage threads, messages, resources persist', async () => {
  const path = await tempPath('mastra.jsonl');
  const storage = new AgentMemoryStorage({ path });
  await storage.saveThread({
    thread: {
      id: 't1',
      resourceId: 'r1',
      title: 'First',
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
    },
  });
  await storage.saveMessages({
    messages: [
      msg('m2', 'second', '2026-01-03T00:00:00Z'),
      msg('m1', 'first', '2026-01-02T00:00:00Z'),
      msg('m3', 'third', '2026-01-04T00:00:00Z'),
    ],
  });

  const fresh = new AgentMemoryStorage({ path });
  const thread = await fresh.getThreadById({ threadId: 't1', resourceId: 'r1' });
  assert.equal(thread.title, 'First');
  assert.ok(thread.createdAt instanceof Date);
  assert.equal(await fresh.getThreadById({ threadId: 't1', resourceId: 'nope' }), null);

  const page = await fresh.listMessages({ threadId: 't1', perPage: 2, page: 0 });
  assert.deepEqual(page.messages.map((m) => m.id), ['m1', 'm2']);
  assert.equal(page.total, 3);
  assert.equal(page.hasMore, true);

  const updated = await fresh.updateThread({ id: 't1', metadata: { k: 1 } });
  assert.equal(updated.title, 'First');
  assert.deepEqual(updated.metadata, { k: 1 });

  const byResource = await fresh.listMessagesByResourceId({ resourceId: 'r1' });
  assert.equal(byResource.total, 3);

  await fresh.updateResource({ resourceId: 'r1', workingMemory: 'likes tea' });
  const resource = await fresh.getResourceById({ resourceId: 'r1' });
  assert.equal(resource.workingMemory, 'likes tea');

  const cloned = await fresh.copyThread({ sourceThreadId: 't1', newThreadId: 't2' });
  assert.equal(cloned.thread.id, 't2');
  assert.equal(Object.keys(cloned.messageIdMap).length, 3);
  assert.equal((await fresh.listThreads({ filter: { resourceId: 'r1' } })).total, 2);

  await fresh.deleteMessages(['m1']);
  assert.equal((await fresh.listMessagesById({ messageIds: ['m1', 'm2'] })).messages.length, 1);
  await fresh.deleteThread({ threadId: 't1' });
  assert.equal(await fresh.getThreadById({ threadId: 't1' }), null);
  assert.equal((await fresh.listMessages({ threadId: 't1' })).total, 0);
});

test('composite store wires the memory domain', async () => {
  const path = await tempPath('mastra.jsonl');
  const composite = createAgentMemoryStore({ path });
  const memory = await composite.getStore('memory');
  assert.ok(memory instanceof AgentMemoryStorage);
});

test('remember and recall tools execute', async () => {
  const path = await tempPath('memory.jsonl');
  const { rememberTool, recallTool } = createAgentMemoryTools({ path, session: 's1' });
  const saved = await rememberTool.execute(
    { text: 'The staging database is on port 5433', tags: ['infra'] },
    {},
  );
  assert.ok(saved.id);
  const found = await recallTool.execute({ query: 'staging database port' }, {});
  assert.equal(found.notes.length, 1);
  assert.match(found.notes[0].text, /5433/);
});
