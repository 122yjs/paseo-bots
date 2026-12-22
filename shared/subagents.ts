import { HELPER_LABEL, PARENT_AGENT_LABEL } from "./chat";
import { reportTo } from "./handoff";
import { bucketRank, chatBucket, type ChatBucketInput } from "./sidebar";

export interface AgentListEntry<Agent> {
  readonly agent: Agent;
}

export interface AgentListPage<Agent> {
  readonly entries: readonly AgentListEntry<Agent>[];
  readonly pageInfo?: {
    readonly hasMore: boolean;
    readonly nextCursor: string | null;
  } | null;
}

export interface SubagentLike extends ChatBucketInput {
  readonly id: string;
  readonly updatedAt: string;
  readonly createdAt?: string;
  readonly archivedAt?: string | null;
  readonly internal?: boolean;
  readonly workspaceId?: string | null;
  readonly labels?: Readonly<Record<string, string>> | null;
  readonly metadata?: Readonly<Record<string, unknown>> | null;
}

export interface AgentListFilter {
  labels?: Record<string, string>;
  workspaceId?: string;
  includeBackground?: boolean;
  excludeSubagents?: boolean;
}

export interface AgentListOptions {
  filter?: AgentListFilter;
  sort?: { key: "updated_at"; direction: "desc" }[];
  page?: { limit: number; cursor?: string };
  signal?: AbortSignal;
}

export interface SubagentWorkspaceEntry {
  readonly id: string;
  readonly metadata?: Readonly<Record<string, unknown>> | null;
}

export interface AgentListApi<Agent extends SubagentLike = SubagentLike> {
  readonly agents: {
    list(options?: AgentListOptions): Promise<AgentListPage<Agent>>;
  };
  readonly workspaces?: {
    list(options?: { filter: { includeBackground: boolean } }): Promise<{ readonly entries: readonly SubagentWorkspaceEntry[] }>;
  };
}

export async function collectAgentPages<Agent extends SubagentLike>(
  api: AgentListApi<Agent>,
  filter: AgentListFilter,
  signal: AbortSignal | undefined,
  agents: Map<string, Agent>,
  accept?: (agent: Agent) => boolean,
): Promise<void> {
  const cursors = new Set<string>();
  let cursor: string | null = null;
  do {
    if (signal?.aborted) throw Object.assign(new Error("Loading chats was canceled."), { name: "AbortError" });
    const result = await api.agents.list({
      filter,
      sort: [{ key: "updated_at", direction: "desc" }],
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
      ...(signal ? { signal } : {}),
    });
    for (const { agent } of result.entries) {
      if (accept && !accept(agent)) continue;
      const previous = agents.get(agent.id);
      if (!previous || (Date.parse(agent.updatedAt) || 0) >= (Date.parse(previous.updatedAt) || 0)) agents.set(agent.id, agent);
    }
    cursor = result.pageInfo?.hasMore ? result.pageInfo.nextCursor : null;
    if (result.pageInfo?.hasMore && (!cursor || cursors.has(cursor))) throw new Error("Paseo could not load the next page of chats. Retry the chat list.");
    if (cursor) cursors.add(cursor);
  } while (cursor);
}

function timestampValue(value: string | null | undefined): number {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Order delegated subagents by urgency first, then newest activity. */
export function sortSubagents<Agent extends SubagentLike>(agents: readonly Agent[]): Agent[] {
  return [...agents].sort((a, b) => {
    const byBucket = bucketRank(chatBucket(a)) - bucketRank(chatBucket(b));
    if (byBucket !== 0) return byBucket;
    const byUpdated = timestampValue(b.updatedAt) - timestampValue(a.updatedAt);
    if (byUpdated !== 0) return byUpdated;
    const byCreated = timestampValue(b.createdAt) - timestampValue(a.createdAt);
    if (byCreated !== 0) return byCreated;
    return a.id.localeCompare(b.id);
  });
}

async function reportingWorkspaceIds<Agent extends SubagentLike>(
  api: AgentListApi<Agent>,
  chatId: string,
  signal?: AbortSignal,
  workspaces?: readonly SubagentWorkspaceEntry[] | Promise<readonly SubagentWorkspaceEntry[] | undefined>,
): Promise<Set<string>> {
  const ids = new Set<string>();
  if (signal?.aborted) return ids;
  try {
    // Callers may share a cached workspace list; without one, ask the host.
    const entries = (await workspaces) ?? (await api.workspaces?.list?.({ filter: { includeBackground: true } }))?.entries ?? [];
    for (const workspace of entries) {
      if (reportTo(workspace.metadata)?.chatId === chatId) ids.add(workspace.id);
    }
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    // Agent markers still work when the host cannot list workspaces.
  }
  return ids;
}

/** Direct children and project agents that still report to the chat after detaching. */
export async function listChatSubagents<Agent extends SubagentLike>(
  api: AgentListApi<Agent>,
  parentAgentId: string,
  signal?: AbortSignal,
  workspaces?: readonly SubagentWorkspaceEntry[] | Promise<readonly SubagentWorkspaceEntry[] | undefined>,
): Promise<Agent[]> {
  const agents = new Map<string, Agent>();
  const isVisible = (agent: Agent) => agent.id !== parentAgentId && !agent.internal && !agent.labels?.[HELPER_LABEL];
  const [, workspaceIds] = await Promise.all([
    collectAgentPages(api, { labels: { [PARENT_AGENT_LABEL]: parentAgentId }, includeBackground: true }, signal, agents, isVisible),
    reportingWorkspaceIds(api, parentAgentId, signal, workspaces),
  ]);
  await collectAgentPages(api, { includeBackground: true }, signal, agents, (agent) => {
    if (!isVisible(agent)) return false;
    return reportTo(agent.metadata)?.chatId === parentAgentId ||
      (agent.workspaceId != null && workspaceIds.has(agent.workspaceId));
  });
  return sortSubagents([...agents.values()].filter((agent) => !agent.archivedAt));
}
