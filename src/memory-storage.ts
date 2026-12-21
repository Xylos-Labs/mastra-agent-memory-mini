/**
 * Mastra memory storage domain backed by a local JSONL file.
 *
 * Implements the abstract `MemoryStorage` domain from `@mastra/core/storage`
 * (threads, messages, resources incl. working memory) so it can be composed:
 *
 *   new MastraCompositeStore({
 *     id: 'agent-memory-mini',
 *     domains: { memory: new AgentMemoryStorage({ path: './memory.jsonl' }) },
 *   })
 *
 * Records are append-only JSONL lines tagged with a `kind` field
 * (`mastra-thread`, `mastra-message`, `mastra-resource`, plus tombstones);
 * the latest line for an id wins. Honest limits: single-process use (no
 * cross-process locking), no observational memory, no pending signals, no
 * run fencing, and whole-file reads, so this suits local-first and small
 * deployments, not high-volume production. Use a database adapter there.
 */
import { randomUUID } from 'node:crypto';
import { MastraCompositeStore, MemoryStorage } from '@mastra/core/storage';
import type {
  StorageCloneThreadInput,
  StorageCopyThreadOutput,
  StorageListMessagesByResourceIdInput,
  StorageListMessagesInput,
  StorageListMessagesOutput,
  StorageListThreadsInput,
  StorageListThreadsOutput,
  StorageResourceType,
} from '@mastra/core/storage';
import { JsonlStore, type JsonRecord } from './store.js';

type Thread = Parameters<MemoryStorage['saveThread']>[0]['thread'];
type Message = Parameters<MemoryStorage['saveMessages']>[0]['messages'][number];
type UpdateMessage = Parameters<MemoryStorage['updateMessages']>[0]['messages'][number];

export interface AgentMemoryStorageConfig {
  /** JSONL file path. Defaults to `./agent-memory-mastra.jsonl`. */
  path?: string;
}

function reviveThread(raw: Record<string, unknown>): Thread {
  return {
    ...(raw as object),
    createdAt: new Date(String(raw.createdAt)),
    updatedAt: new Date(String(raw.updatedAt)),
  } as Thread;
}

function reviveMessage(raw: Record<string, unknown>): Message {
  return {
    ...(raw as object),
    createdAt: new Date(String(raw.createdAt)),
  } as Message;
}

function reviveResource(raw: Record<string, unknown>): StorageResourceType {
  return {
    ...(raw as object),
    createdAt: new Date(String(raw.createdAt)),
    updatedAt: new Date(String(raw.updatedAt)),
  } as StorageResourceType;
}

function paginate<T>(
  items: T[],
  page: number,
  perPage: number | false,
): { items: T[]; total: number; page: number; perPage: number | false; hasMore: boolean } {
  const total = items.length;
  if (perPage === false) {
    return { items, total, page: 0, perPage: false, hasMore: false };
  }
  const start = page * perPage;
  return {
    items: items.slice(start, start + perPage),
    total,
    page,
    perPage,
    hasMore: start + perPage < total,
  };
}

export class AgentMemoryStorage extends MemoryStorage {
  readonly supportsPartialThreadUpdate = true;
  readonly listThreadsPaginatesInMemory = true;
  readonly store: JsonlStore;

  constructor(config: AgentMemoryStorageConfig = {}) {
    super();
    this.store = new JsonlStore(config.path ?? './agent-memory-mastra.jsonl');
  }

  override async init(): Promise<void> {
    await this.store.readAll();
  }

  private async load(): Promise<{
    threads: Map<string, Thread>;
    messages: Map<string, Message>;
    resources: Map<string, StorageResourceType>;
  }> {
    const threads = new Map<string, Thread>();
    const messages = new Map<string, Message>();
    const resources = new Map<string, StorageResourceType>();
    for (const record of await this.store.readAll()) {
      const kind = record.kind;
      if (kind === 'mastra-thread') {
        const thread = reviveThread(record.thread as Record<string, unknown>);
        threads.set(thread.id, thread);
      } else if (kind === 'mastra-thread-delete') {
        threads.delete(String(record.threadId));
        for (const [id, message] of messages) {
          if (message.threadId === record.threadId) messages.delete(id);
        }
      } else if (kind === 'mastra-message') {
        const message = reviveMessage(record.message as Record<string, unknown>);
        messages.set(message.id, message);
      } else if (kind === 'mastra-message-delete') {
        messages.delete(String(record.messageId));
      } else if (kind === 'mastra-resource') {
        const resource = reviveResource(record.resource as Record<string, unknown>);
        resources.set(resource.id, resource);
      }
    }
    return { threads, messages, resources };
  }

  private async append(kind: string, payload: JsonRecord): Promise<void> {
    await this.store.appendRecord({ kind, ...payload });
  }

  override async dangerouslyClearAll(): Promise<void> {
    const records = await this.store.readAll();
    await this.store.rewrite(
      records.filter((r) => !String(r.kind ?? '').startsWith('mastra-')),
    );
  }

  override supportsRunFencing(): boolean {
    return false;
  }

  async getThreadById({
    threadId,
    resourceId,
  }: {
    threadId: string;
    resourceId?: string;
  }): Promise<Thread | null> {
    const { threads } = await this.load();
    const thread = threads.get(threadId);
    if (!thread) return null;
    if (resourceId && thread.resourceId !== resourceId) return null;
    return thread;
  }

  async saveThread({ thread }: { thread: Thread }): Promise<Thread> {
    const saved: Thread = { ...thread, updatedAt: new Date() };
    await this.append('mastra-thread', { thread: saved as unknown as JsonRecord });
    return saved;
  }

  async updateThread({
    id,
    title,
    metadata,
  }: {
    id: string;
    title?: string;
    metadata?: Record<string, unknown>;
  }): Promise<Thread> {
    const { threads } = await this.load();
    const existing = threads.get(id);
    if (!existing) throw new Error(`Thread not found: ${id}`);
    const updated: Thread = {
      ...existing,
      ...(title !== undefined ? { title } : {}),
      ...(metadata !== undefined ? { metadata } : {}),
      updatedAt: new Date(),
    };
    await this.append('mastra-thread', { thread: updated as unknown as JsonRecord });
    return updated;
  }

  async deleteThread({ threadId }: { threadId: string }): Promise<void> {
    await this.append('mastra-thread-delete', { threadId });
  }

  private filterMessages(
    messages: Message[],
    args: StorageListMessagesInput | StorageListMessagesByResourceIdInput,
  ): Message[] {
    let out = messages;
    if ('threadId' in args) {
      const ids = new Set(Array.isArray(args.threadId) ? args.threadId : [args.threadId]);
      out = out.filter((m) => m.threadId !== undefined && ids.has(m.threadId));
    }
    if (args.resourceId) out = out.filter((m) => m.resourceId === args.resourceId);
    const range = args.filter?.dateRange;
    if (range?.start) {
      const start = range.start.getTime();
      out = out.filter((m) =>
        range.startExclusive
          ? m.createdAt.getTime() > start
          : m.createdAt.getTime() >= start,
      );
    }
    if (range?.end) {
      const end = range.end.getTime();
      out = out.filter((m) =>
        range.endExclusive ? m.createdAt.getTime() < end : m.createdAt.getTime() <= end,
      );
    }
    const metadata = args.filter?.metadata;
    if (metadata) {
      out = out.filter((m) => {
        const own = (m.content?.metadata ?? {}) as Record<string, unknown>;
        return Object.entries(metadata).every(([key, value]) => own[key] === value);
      });
    }
    const direction = args.orderBy?.direction ?? 'ASC';
    out.sort(
      (a, b) =>
        (a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id)) *
        (direction === 'DESC' ? -1 : 1),
    );
    return out;
  }

  private async listMessagesInternal(
    args: StorageListMessagesInput | StorageListMessagesByResourceIdInput,
  ): Promise<StorageListMessagesOutput> {
    const { messages } = await this.load();
    const all = [...messages.values()];
    let filtered = this.filterMessages([...all], args);
    if (args.include?.length) {
      const byId = new Map(all.map((m) => [m.id, m]));
      const seen = new Set(filtered.map((m) => m.id));
      const extra: Message[] = [];
      for (const include of args.include) {
        const target = byId.get(include.id);
        if (!target) continue;
        if (args.resourceId && target.resourceId !== args.resourceId) continue;
        const threadMessages = all
          .filter((m) => m.threadId === target.threadId)
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
        const index = threadMessages.findIndex((m) => m.id === target.id);
        const from = Math.max(0, index - (include.withPreviousMessages ?? 0));
        const to = Math.min(
          threadMessages.length,
          index + 1 + (include.withNextMessages ?? 0),
        );
        for (const message of threadMessages.slice(from, to)) {
          if (!seen.has(message.id)) {
            seen.add(message.id);
            extra.push(message);
          }
        }
      }
      filtered = this.filterMessages([...filtered, ...extra], {
        ...args,
        filter: undefined,
      } as StorageListMessagesInput);
    }
    const page = args.page ?? 0;
    const perPage = args.perPage ?? 40;
    const result = paginate(filtered, page, perPage);
    return {
      messages: result.items,
      total: result.total,
      page: result.page,
      perPage: result.perPage,
      hasMore: result.hasMore,
    };
  }

  async listMessages(args: StorageListMessagesInput): Promise<StorageListMessagesOutput> {
    return this.listMessagesInternal(args);
  }

  override async listMessagesByResourceId(
    args: StorageListMessagesByResourceIdInput,
  ): Promise<StorageListMessagesOutput> {
    return this.listMessagesInternal(args);
  }

  async listMessagesById({
    messageIds,
  }: {
    messageIds: string[];
  }): Promise<{ messages: Message[] }> {
    const { messages } = await this.load();
    return {
      messages: messageIds
        .map((id) => messages.get(id))
        .filter((m): m is Message => m !== undefined),
    };
  }

  async saveMessages(args: { messages: Message[] }): Promise<{ messages: Message[] }> {
    for (const message of args.messages) {
      await this.append('mastra-message', {
        message: message as unknown as JsonRecord,
      });
    }
    return { messages: args.messages };
  }

  async updateMessages(args: { messages: UpdateMessage[] }): Promise<Message[]> {
    const { messages } = await this.load();
    const updated: Message[] = [];
    for (const patch of args.messages) {
      const existing = messages.get(patch.id);
      if (!existing) continue;
      const next: Message = {
        ...existing,
        ...patch,
        content: {
          ...existing.content,
          ...(patch.content?.metadata !== undefined
            ? { metadata: patch.content.metadata }
            : {}),
          ...(patch.content?.content !== undefined
            ? { content: patch.content.content }
            : {}),
        },
      } as Message;
      await this.append('mastra-message', { message: next as unknown as JsonRecord });
      updated.push(next);
    }
    return updated;
  }

  override async deleteMessages(messageIds: string[]): Promise<void> {
    for (const messageId of messageIds) {
      await this.append('mastra-message-delete', { messageId });
    }
  }

  async listThreads(args: StorageListThreadsInput): Promise<StorageListThreadsOutput> {
    const { threads } = await this.load();
    let out = [...threads.values()];
    if (args.filter?.resourceId) {
      out = out.filter((t) => t.resourceId === args.filter?.resourceId);
    }
    if (args.filter?.metadata) {
      out = out.filter((t) =>
        Object.entries(args.filter?.metadata ?? {}).every(
          ([key, value]) => t.metadata?.[key] === value,
        ),
      );
    }
    const field = args.orderBy?.field ?? 'updatedAt';
    const direction = args.orderBy?.direction ?? 'DESC';
    out.sort(
      (a, b) =>
        (a[field].getTime() - b[field].getTime() || a.id.localeCompare(b.id)) *
        (direction === 'DESC' ? -1 : 1),
    );
    const result = paginate(out, args.page ?? 0, args.perPage ?? 100);
    return {
      threads: result.items,
      total: result.total,
      page: result.page,
      perPage: result.perPage,
      hasMore: result.hasMore,
    };
  }

  override async copyThread(
    args: StorageCloneThreadInput,
  ): Promise<StorageCopyThreadOutput> {
    const { threads, messages } = await this.load();
    const source = threads.get(args.sourceThreadId);
    if (!source) throw new Error(`Thread not found: ${args.sourceThreadId}`);
    const now = new Date();
    const thread: Thread = {
      ...source,
      id: args.newThreadId ?? randomUUID(),
      resourceId: args.resourceId ?? source.resourceId,
      title: args.title ?? source.title,
      createdAt: now,
      updatedAt: now,
      metadata: {
        ...(source.metadata ?? {}),
        ...(args.metadata ?? {}),
        clone: { sourceThreadId: source.id, clonedAt: now.toISOString() },
      },
    };
    let sourceMessages = [...messages.values()]
      .filter((m) => m.threadId === source.id)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const filter = args.options?.messageFilter;
    if (filter?.messageIds) {
      const ids = new Set(filter.messageIds);
      sourceMessages = sourceMessages.filter((m) => ids.has(m.id));
    }
    if (filter?.startDate) {
      sourceMessages = sourceMessages.filter((m) => m.createdAt >= (filter.startDate as Date));
    }
    if (filter?.endDate) {
      sourceMessages = sourceMessages.filter((m) => m.createdAt <= (filter.endDate as Date));
    }
    if (args.options?.messageLimit !== undefined) {
      sourceMessages = sourceMessages.slice(-args.options.messageLimit);
    }
    await this.saveThread({ thread });
    const messageIdMap: Record<string, string> = {};
    const copies = sourceMessages.map((message) => {
      const id = randomUUID();
      messageIdMap[message.id] = id;
      return { ...message, id, threadId: thread.id, resourceId: thread.resourceId };
    });
    await this.saveMessages({ messages: copies });
    return { thread, messageIdMap };
  }

  override async getResourceById({
    resourceId,
  }: {
    resourceId: string;
  }): Promise<StorageResourceType | null> {
    const { resources } = await this.load();
    return resources.get(resourceId) ?? null;
  }

  override async saveResource({
    resource,
  }: {
    resource: StorageResourceType;
  }): Promise<StorageResourceType> {
    await this.append('mastra-resource', {
      resource: resource as unknown as JsonRecord,
    });
    return resource;
  }

  override async updateResource({
    resourceId,
    workingMemory,
    metadata,
  }: {
    resourceId: string;
    workingMemory?: string;
    metadata?: Record<string, unknown>;
  }): Promise<StorageResourceType> {
    const { resources } = await this.load();
    const existing = resources.get(resourceId);
    const now = new Date();
    const resource: StorageResourceType = {
      id: resourceId,
      workingMemory: workingMemory ?? existing?.workingMemory,
      metadata: metadata ?? existing?.metadata ?? {},
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await this.append('mastra-resource', {
      resource: resource as unknown as JsonRecord,
    });
    return resource;
  }
}

/**
 * Convenience composite store with only the memory domain wired, ready to
 * pass as `storage` to `new Mastra(...)` or `new Memory({ storage })`.
 */
export function createAgentMemoryStore(
  config: AgentMemoryStorageConfig & { id?: string } = {},
): MastraCompositeStore {
  return new MastraCompositeStore({
    id: config.id ?? 'agent-memory-mini',
    domains: { memory: new AgentMemoryStorage(config) },
  });
}
