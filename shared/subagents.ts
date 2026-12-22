import { HELPER_LABEL, isSubagentLabels, isWorktreeWorkspace, PARENT_AGENT_LABEL } from "./chat";
import { reportTo, type ReportTo } from "./handoff";
import { listAllWorkspaces, mergeAgent, type ListPageInfo, type WorkspaceListApi } from "./listing";
import { bucketRank, chatBucket, type ChatBucketInput } from "./sidebar";

export interface AgentListEntry<Agent> {
  readonly agent: Agent;
}

export interface AgentListPage<Agent> {
  readonly entries: readonly AgentListEntry<Agent>[];
  readonly pageInfo?: ListPageInfo | null;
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
  readonly projectRootPath?: string | null;
  readonly workspaceDirectory?: string | null;
  readonly metadata?: Readonly<Record<string, unknown>> | null;
}

export interface AgentListApi<Agent extends SubagentLike = SubagentLike> extends WorkspaceListApi<SubagentWorkspaceEntry> {
  readonly agents: {
    list(options?: AgentListOptions): Promise<AgentListPage<Agent>>;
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
      mergeAgent(agents, agent);
    }
    const next = result.pageInfo?.hasMore ? (result.pageInfo.nextCursor ?? null) : null;
    if (result.pageInfo?.hasMore && (!next || cursors.has(next))) throw new Error("Paseo could not load the next page of chats. Retry the chat list.");
    if (next) cursors.add(next);
    cursor = next;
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

async function reportingWorktreeMarkers<Agent extends SubagentLike>(
  api: AgentListApi<Agent>,
  chatId: string,
  signal?: AbortSignal,
  workspaces?: readonly SubagentWorkspaceEntry[] | Promise<readonly SubagentWorkspaceEntry[] | undefined>,
): Promise<Map<string, ReportTo>> {
  const markers = new Map<string, ReportTo>();
  if (signal?.aborted) return markers;
  try {
    // Callers may share a cached workspace list; without one, ask the host.
    const entries = (await workspaces) ?? (await listAllWorkspaces(api, signal));
    for (const workspace of entries) {
      const candidate = reportTo(workspace.metadata);
      // Match handoff-notifications.ts: only worktree markers cover agents started after delegation.
      if (candidate?.chatId === chatId && isWorktreeWorkspace(workspace)) markers.set(workspace.id, candidate);
    }
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    // Agent markers still work when the host cannot list workspaces.
  }
  return markers;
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
  const [, worktreeMarkers] = await Promise.all([
    collectAgentPages(api, { labels: { [PARENT_AGENT_LABEL]: parentAgentId }, includeBackground: true }, signal, agents, isVisible),
    reportingWorktreeMarkers(api, parentAgentId, signal, workspaces),
  ]);
  await collectAgentPages(api, { includeBackground: true }, signal, agents, (agent) => {
    if (!isVisible(agent) || isSubagentLabels(agent.labels as Record<string, string> | null | undefined)) return false;
    const own = reportTo(agent.metadata);
    if (own) return own.chatId === parentAgentId;
    const workspaceMarker = agent.workspaceId != null ? worktreeMarkers.get(agent.workspaceId) : undefined;
    return Boolean(workspaceMarker && agent.createdAt && Date.parse(agent.createdAt) > Date.parse(workspaceMarker.markedAt));
  });
  return sortSubagents([...agents.values()].filter((agent) => !agent.archivedAt));
}
