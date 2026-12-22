import { BOT_LABEL } from "../shared/bot";
import { isBotWorkspace, isNotBotChat, type BotWorkspaceIdentity } from "../shared/chat";
import { botWorkspaceIdentity, listAllWorkspaces, mergeAgent } from "../shared/listing";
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
    const entries = await listAllWorkspaces(api, signal);
    const bot = botWorkspaceIdentity(options?.bot ?? botId);
    return [...new Set(entries.filter((workspace) => isBotWorkspace(workspace, bot)).map((workspace) => workspace.id))];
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
  options?: ListBotChatsOptions,
): Promise<Map<string, PaseoAgent>[]> {
  const workspaceIds = await resolveBotWorkspaceIds(api, botId, signal, options);
  const maps = workspaceIds.map(() => new Map<string, PaseoAgent>());
  const accept = (agent: PaseoAgent) => {
    if (agent.internal || isNotBotChat(agent.labels)) return false;
    const owner = agent.labels?.[BOT_LABEL];
    return !owner || owner === botId;
  };
  for (let i = 0; i < workspaceIds.length; i += WORKSPACE_LIST_CONCURRENCY) {
    await Promise.all(
      workspaceIds
        .slice(i, i + WORKSPACE_LIST_CONCURRENCY)
        .map((workspaceId, offset) =>
          collectAgentPages(
            api,
            { workspaceId, includeBackground: true, excludeSubagents: true },
            signal,
            maps[i + offset]!,
            accept,
          ),
        ),
    );
  }
  return maps;
}

/** Read every page: the host's default list window is not a bot's entire chat history. */
export async function listBotChats(
  api: PaseoApi,
  botId: string,
  signal?: AbortSignal,
  host = "local",
  options?: ListBotChatsOptions,
): Promise<BotChat[]> {
  const labelAgents = new Map<string, PaseoAgent>();
  const [, workspaceMaps] = await Promise.all([
    collectAgentPages(api, { labels: { [BOT_LABEL]: botId }, includeBackground: true }, signal, labelAgents),
    collectBotWorkspaceChats(api, botId, signal, options),
  ]);
  const agents = new Map<string, PaseoAgent>();
  for (const agent of labelAgents.values()) mergeAgent(agents, agent);
  for (const map of workspaceMaps) {
    for (const agent of map.values()) mergeAgent(agents, agent);
  }

  return orderChats(
    [...agents.values()]
      .filter((agent) => !agent.archivedAt && !isChatArchiving(host, agent.id))
      .map((agent) => ({ ...agent, activityAt: observeChatActivity(host, agent) })),
    "activity",
  );
}
