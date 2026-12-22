import { environmentManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useChatSubagents } from "../client/data";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("@getpaseo/plugin/client", () => ({
  getPaseoClient: () => null,
  usePaseo: () => null,
  useHosts: () => [],
  useRpc: () => rpc,
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const initialIsServer = environmentManager.isServer();
let root: ReactTestRenderer | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  rpc.mockReset();
  environmentManager.setIsServer(() => initialIsServer);
  vi.useRealTimers();
});

function Harness({ host }: { host: Parameters<typeof useChatSubagents>[0] }) {
  useChatSubagents(host, "parent-1");
  return null;
}

describe("useChatSubagents RPC retry policy", () => {
  it("does not retry transient local RPC errors before the 60s refetch backoff", async () => {
    vi.useFakeTimers();
    environmentManager.setIsServer(() => false);
    const listAgents = vi.fn();
    const listWorkspaces = vi.fn();
    const host = {
      api: { agents: { list: listAgents }, workspaces: { list: listWorkspaces } },
      key: "local",
      label: "Local",
      isLocal: true,
      online: true,
    } as never;
    rpc.mockRejectedValue(
      new Error("Request failed: Plugin RPC timed out: paseo-bots.bots.subagents.list requestType=plugin.rpc.invoke.request code=handler_error"),
    );

    const queryClient = new QueryClient();
    await act(async () => {
      root = create(
        <QueryClientProvider client={queryClient}>
          <Harness host={host} />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(listAgents).not.toHaveBeenCalled();
    expect(listWorkspaces).not.toHaveBeenCalled();
    queryClient.clear();
  });
});
