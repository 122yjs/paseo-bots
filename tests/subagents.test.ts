import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { listChatSubagents, sortSubagents } from "../shared/subagents";
import { subagentsListRpc } from "../shared/rpc";
import { canStopSubagent, subagentModelLabel, summarizeSubagents } from "../client/chat/subagents-logic";
import type { PaseoAgent } from "../client/paseo";
import { REPORT_TO_METADATA } from "../shared/handoff";

const hooks = vi.hoisted(() => ({
  rpc: vi.fn(),
  queryOptions: null as null | {
    queryFn: (ctx: { signal?: AbortSignal }) => Promise<unknown>;
    refetchInterval?: false | ((query: { state: { status: string; data?: PaseoAgent[] } }) => number);
  },
  fetchQuery: vi.fn(),
}));
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("@getpaseo/plugin/client", () => ({
  getPaseoClient: () => null,
  usePaseo: () => null,
  useHosts: () => [],
  useRpc: () => hooks.rpc,
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryFn: (ctx: { signal?: AbortSignal }) => Promise<unknown> }) => {
    hooks.queryOptions = options;
    return { data: undefined };
  },
  useQueryClient: () => ({ fetchQuery: hooks.fetchQuery }),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeAgent(
  id: string,
  overrides: Partial<PaseoAgent> = {},
): PaseoAgent {
  return {
    id,
    title: id,
    status: "idle",
    updatedAt: "2026-12-16T00:00:00Z",
    createdAt: "2026-12-16T00:00:00Z",
    archivedAt: null,
    internal: false,
    pendingPermissions: [],
    requiresAttention: false,
    attentionReason: null,
    provider: "codex",
    model: "gpt-5.4",
    labels: { "paseo.parent-agent-id": "parent-1" },
    ...overrides,
  } as unknown as PaseoAgent;
}

describe("listChatSubagents", () => {
  const marker = (chatId: string) => ({ [REPORT_TO_METADATA]: { chatId, markedAt: "2026-12-15T00:00:00Z" } });

  it("queries with parent label + includeBackground and filters non-subagent records", async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({
        entries: [
          { agent: makeAgent("done-new", { status: "idle", updatedAt: "2026-12-16T03:00:00Z", background: true } as Partial<PaseoAgent>) },
          { agent: makeAgent("helper", { labels: { "paseo.parent-agent-id": "parent-1", "paseo-bots.helper": "auto-rename" } }) },
          { agent: makeAgent("internal-child", { internal: true }) },
          { agent: makeAgent("parent-1") },
        ],
        pageInfo: { hasMore: true, nextCursor: "page-2" },
      })
      .mockResolvedValueOnce({
        entries: [
          { agent: makeAgent("working", { status: "running", updatedAt: "2026-12-16T01:00:00Z" }) },
          { agent: makeAgent("archived", { status: "running", archivedAt: "2026-12-16T02:00:00Z" }) },
          { agent: makeAgent("waiting", { status: "idle", waitingOn: 1, updatedAt: "2026-12-16T02:00:00Z" } as Partial<PaseoAgent>) },
        ],
        pageInfo: { hasMore: false, nextCursor: null },
      })
      .mockResolvedValueOnce({ entries: [] });

    const result = await listChatSubagents({ agents: { list } } as never, "parent-1");
    expect(result.map((agent) => agent.id)).toEqual(["working", "waiting", "done-new"]);
    expect(list.mock.calls[0]?.[0]).toMatchObject({
      filter: { labels: { "paseo.parent-agent-id": "parent-1" }, includeBackground: true },
    });
    expect(list.mock.calls[1]?.[0]).toMatchObject({
      page: { cursor: "page-2" },
    });
  });

  it("excludes subagents archived on a later page", async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({
        entries: [{ agent: makeAgent("late-archive", { updatedAt: "2026-12-16T01:00:00Z" }) }],
        pageInfo: { hasMore: true, nextCursor: "page-2" },
      })
      .mockResolvedValueOnce({
        entries: [{ agent: makeAgent("late-archive", { updatedAt: "2026-12-16T02:00:00Z", archivedAt: "2026-12-16T02:00:00Z" }) }],
        pageInfo: { hasMore: false, nextCursor: null },
      })
      .mockResolvedValueOnce({ entries: [] });

    expect(await listChatSubagents({ agents: { list } } as never, "parent-1")).toEqual([]);
  });

  it("includes only visible detached agents reporting to this chat", async () => {
    const detached = { labels: {}, metadata: marker("parent-1") };
    const list = vi.fn(async ({ filter }) => ({
      entries: filter.labels ? [] : [
        { agent: makeAgent("detached", detached) },
        { agent: makeAgent("other", { labels: {}, metadata: marker("parent-2") }) },
        { agent: makeAgent("archived", { ...detached, archivedAt: "2026-12-16T02:00:00Z" }) },
        { agent: makeAgent("helper", { ...detached, labels: { "paseo-bots.helper": "auto-rename" } }) },
        { agent: makeAgent("internal", { ...detached, internal: true }) },
        { agent: makeAgent("parent-1", detached) },
      ],
    }));

    const result = await listChatSubagents({ agents: { list } } as never, "parent-1");
    expect(result.map((agent) => agent.id)).toEqual(["detached"]);
  });

  it("includes agents in workspaces reporting to this chat without duplicating direct children", async () => {
    const child = makeAgent("child", { workspaceId: "worktree" });
    const list = vi.fn(async ({ filter }) => ({
      entries: filter.labels ? [{ agent: child }] : [
        { agent: child },
        { agent: makeAgent("continuation", { labels: {}, workspaceId: "worktree" }) },
        { agent: makeAgent("other", { labels: {}, workspaceId: "other-worktree" }) },
      ],
    }));
    const workspaces = {
      list: vi.fn().mockResolvedValue({
        entries: [
          { id: "worktree", projectRootPath: "/repo", workspaceDirectory: "/repo-wt", metadata: marker("parent-1") },
          { id: "other-worktree", projectRootPath: "/repo", workspaceDirectory: "/repo-wt-2", metadata: marker("parent-2") },
        ],
      }),
    };

    const result = await listChatSubagents({ agents: { list }, workspaces } as never, "parent-1");
    expect(result.map((agent) => agent.id)).toEqual(["child", "continuation"]);
  });

  it("excludes conflicting own report-to, parent-labeled, main-checkout, and pre-marker agents", async () => {
    const list = vi.fn(async ({ filter }) => ({
      entries: filter.labels ? [] : [
        { agent: makeAgent("conflict-own", { labels: {}, workspaceId: "wt-1", metadata: marker("parent-2") }) },
        { agent: makeAgent("other-parent-label", { labels: { "paseo.parent-agent-id": "parent-2" }, workspaceId: "wt-1" }) },
        { agent: makeAgent("main-checkout", { labels: {}, workspaceId: "main-1" }) },
        { agent: makeAgent("before-marker", { labels: {}, workspaceId: "wt-1", createdAt: "2026-12-14T23:59:59Z" }) },
        { agent: makeAgent("equal-marker", { labels: {}, workspaceId: "wt-1", createdAt: "2026-12-15T00:00:00Z" }) },
        { agent: makeAgent("after-marker", { labels: {}, workspaceId: "wt-1", createdAt: "2026-12-15T00:00:01Z" }) },
      ],
    }));
    const workspaces = {
      list: vi.fn().mockResolvedValue({
        entries: [
          { id: "wt-1", projectRootPath: "/repo", workspaceDirectory: "/repo-wt", metadata: marker("parent-1") },
          { id: "main-1", projectRootPath: "/repo", workspaceDirectory: "/repo", metadata: marker("parent-1") },
        ],
      }),
    };

    const result = await listChatSubagents({ agents: { list }, workspaces } as never, "parent-1");
    expect(result.map((agent) => agent.id)).toEqual(["after-marker"]);
  });

  it("sorts subagents by urgency rank and then latest updatedAt", () => {
    const sorted = sortSubagents([
      makeAgent("done-old", { updatedAt: "2026-12-16T01:00:00Z" }),
      makeAgent("done-new", { updatedAt: "2026-12-16T05:00:00Z" }),
      makeAgent("failed", { status: "error", updatedAt: "2026-12-16T02:00:00Z" }),
      makeAgent("attention", { requiresAttention: true, updatedAt: "2026-12-16T04:00:00Z" }),
      makeAgent("running", { status: "running", updatedAt: "2026-12-16T02:00:00Z" }),
      makeAgent("needs-input", { pendingPermissions: [{}] as never, updatedAt: "2026-12-16T00:30:00Z" }),
      makeAgent("waiting", { waitingOn: 2, updatedAt: "2026-12-16T03:00:00Z" } as Partial<PaseoAgent>),
    ]);
    expect(sorted.map((agent) => agent.id)).toEqual([
      "needs-input",
      "failed",
      "running",
      "waiting",
      "attention",
      "done-new",
      "done-old",
    ]);
  });

  it("validates required subagent fields with passthrough, falls back only on unsupported RPC errors, and backs off polling on error", async () => {
    const child = makeAgent("child-1", { metadata: { custom: true }, workspaceId: "wks-1" } as Partial<PaseoAgent>);
    const parsed = subagentsListRpc.output.parse({ agents: [child] });
    expect(parsed.agents[0]).toEqual(child);
    expect(subagentsListRpc.output.safeParse({ agents: [{ id: "child-1", status: "idle" }] }).success).toBe(false);
    expect(subagentsListRpc.output.safeParse({ agents: [{ id: "child-1", updatedAt: "2026-12-16T00:00:00Z" }] }).success).toBe(false);
    expect(subagentsListRpc.output.safeParse({ agents: [{ status: "idle", updatedAt: "2026-12-16T00:00:00Z" }] }).success).toBe(false);
    expect(subagentsListRpc.input.safeParse({ parentAgentId: "parent-1", extra: true }).success).toBe(false);

    const { useChatSubagents } = await import("../client/data");
    const list = vi.fn(async ({ filter }: { filter: Record<string, unknown> }) => ({
      entries: filter.labels ? [{ agent: child }] : [],
      pageInfo: { hasMore: false, nextCursor: null },
    }));
    const host = { api: { agents: { list }, workspaces: { list: vi.fn() } }, key: "local", label: "Local", isLocal: true, online: true } as never;

    let renderer: ReturnType<typeof create> | undefined;
    function Harness() {
      useChatSubagents(host, "parent-1");
      return null;
    }
    await act(async () => {
      renderer = create(createElement(Harness));
    });

    hooks.rpc.mockReset();
    hooks.fetchQuery.mockReset();
    hooks.rpc.mockRejectedValueOnce(new Error("Request failed: Plugin RPC timed out: paseo-bots.bots.subagents.list requestType=plugin.rpc.invoke.request code=handler_error"));
    await expect(hooks.queryOptions!.queryFn({})).rejects.toThrow("timed out");
    expect(list).not.toHaveBeenCalled();
    expect(hooks.fetchQuery).not.toHaveBeenCalled();

    hooks.rpc.mockRejectedValueOnce(new Error("network down"));
    await expect(hooks.queryOptions!.queryFn({})).rejects.toThrow("network down");
    expect(list).not.toHaveBeenCalled();

    hooks.rpc.mockRejectedValueOnce(new Error("Plugin is not available: paseo-bots"));
    await expect(hooks.queryOptions!.queryFn({})).rejects.toThrow("not available");
    expect(list).not.toHaveBeenCalled();

    hooks.fetchQuery.mockResolvedValueOnce([]);
    hooks.rpc.mockRejectedValueOnce(new Error("Request failed: Plugin paseo-bots does not contribute RPC bots.subagents.list requestType=plugin.rpc.invoke.request code=handler_error"));
    const result = await hooks.queryOptions!.queryFn({});
    expect(hooks.rpc).toHaveBeenCalledWith({ parentAgentId: "parent-1" });
    expect(hooks.fetchQuery).toHaveBeenCalledTimes(1);
    expect((result as PaseoAgent[]).map((agent) => agent.id)).toEqual(["child-1"]);

    hooks.fetchQuery.mockResolvedValueOnce([]);
    hooks.rpc.mockRejectedValueOnce(new Error("Unknown RPC method: bots.subagents.list"));
    const result2 = await hooks.queryOptions!.queryFn({});
    expect((result2 as PaseoAgent[]).map((agent) => agent.id)).toEqual(["child-1"]);

    const interval = hooks.queryOptions!.refetchInterval as (query: { state: { status: string; data?: PaseoAgent[] } }) => number;
    expect(interval({ state: { status: "error", data: [makeAgent("active", { status: "running" })] } })).toBe(60_000);
    expect(interval({ state: { status: "success", data: [makeAgent("active", { status: "running" })] } })).toBe(5_000);
    expect(interval({ state: { status: "success", data: [makeAgent("idle", { status: "idle" })] } })).toBe(15_000);
    await act(async () => renderer!.unmount());
  });
});

describe("subagents-logic", () => {
  it("summarizes totals, aggregate bucket, and active counts", () => {
    expect(summarizeSubagents([])).toEqual({ total: 0, bucket: "done", counts: [] });
    expect(
      summarizeSubagents([
        { status: "idle" },
        { status: "running" },
        { status: "idle", waitingOn: 1 },
        { status: "error" },
      ]),
    ).toEqual({
      total: 4,
      bucket: "failed",
      counts: [
        { bucket: "failed", count: 1 },
        { bucket: "running", count: 1 },
        { bucket: "waiting", count: 1 },
      ],
    });
  });

  it("extracts model or provider fallback subtitle and stoppable state", () => {
    expect(subagentModelLabel({ provider: "codex", model: "  claude-haiku-4-5  " })).toBe("claude-haiku-4-5");
    expect(subagentModelLabel({ provider: "claude", model: "   " })).toBe("claude");
    expect(subagentModelLabel({ provider: "", model: null })).toBeNull();
    expect(canStopSubagent({ status: "running" })).toBe(true);
    expect(canStopSubagent({ status: "initializing" })).toBe(true);
    expect(canStopSubagent({ status: "idle" })).toBe(false);
    expect(canStopSubagent({ status: "error" })).toBe(false);
  });
});
