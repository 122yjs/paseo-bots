import { BOT_LABEL } from "../shared/bot";
import { isBotWorkspace, isNotBotChat, type BotWorkspaceIdentity } from "../shared/chat";
import { collectAgentPages } from "../shared/subagents";
import type { PaseoAgent, PaseoApi } from "./paseo";
import { isChatArchiving } from "./chat-archive";
import { observeChatActivity } from "./chat-activity";
import { orderChats } from "../shared/sidebar";

export type BotChat = PaseoAgent & { activityAt: string };

export interface ListBotChatsOptions {
  bot?: BotWorkspaceIdentity;
  /** Pre-resolved workspace IDs belonging to this bot so callers can share one workspaces.list query. */
  workspaceIds?: readonly string[] | Promise<readonly string[] | undefined>;
}

const WORKSPACE_LIST_CONCURRENCY = 8;

async function resolveBotWorkspaceIds(
  api: PaseoApi,
  botId: string,
  signal: AbortSignal | undefined,
  options?: ListBotChatsOptions,
): Promise<string[]> {
  if (options?.workspaceIds !== undefined) {
    const provided = await options.workspaceIds;
    if (provided !== undefined) return [...new Set(provided)];
  }
  if (typeof api.workspaces?.list !== "function") return [];
  if (signal?.aborted) throw Object.assign(new Error("Loading chats was canceled."), { name: "AbortError" });
  try {
    const result = await api.workspaces.list({ filter: { includeBackground: true } });
    const bot = options?.bot ?? { id: botId, name: "", cwd: null, chatWorkspace: "background" as const };
    return [...new Set(result.entries.filter((workspace) => isBotWorkspace(workspace, bot)).map((workspace) => workspace.id))];
  } catch (error) {
    if (signal?.aborted) {
      throw error instanceof Error && error.name === "AbortError"
        ? error
        : Object.assign(new Error("Loading chats was canceled."), { name: "AbortError" });
    }
    return [];
  }
}

async function collectBotWorkspaceChats(
  api: PaseoApi,
  botId: string,
  signal: AbortSignal | undefined,
  agents: Map<string, PaseoAgent>,
  options?: ListBotChatsOptions,
): Promise<void> {
  const workspaceIds = await resolveBotWorkspaceIds(api, botId, signal, options);
  const accept = (agent: PaseoAgent) => {
    if (agent.internal || isNotBotChat(agent.labels)) return false;
    const owner = agent.labels?.[BOT_LABEL];
    return !owner || owner === botId;
  };
  for (let i = 0; i < workspaceIds.length; i += WORKSPACE_LIST_CONCURRENCY) {
    await Promise.all(
      workspaceIds
        .slice(i, i + WORKSPACE_LIST_CONCURRENCY)
        .map((workspaceId) =>
          collectAgentPages(
            api,
            { workspaceId, includeBackground: true, excludeSubagents: true },
            signal,
            agents,
            accept,
          ),
        ),
    );
  }
}

/** Read every page: the host's default list window is not a bot's entire chat history. */
export async function listBotChats(
  api: PaseoApi,
  botId: string,
  signal?: AbortSignal,
  host = "local",
  options?: ListBotChatsOptions,
): Promise<BotChat[]> {
  const agents = new Map<string, PaseoAgent>();
  await Promise.all([
    collectAgentPages(api, { labels: { [BOT_LABEL]: botId }, includeBackground: true }, signal, agents),
    collectBotWorkspaceChats(api, botId, signal, agents, options),
  ]);

  return orderChats(
    [...agents.values()]
      .filter((agent) => !agent.archivedAt && !isChatArchiving(host, agent.id))
      .map((agent) => ({ ...agent, activityAt: observeChatActivity(host, agent) })),
    "activity",
  );
}
