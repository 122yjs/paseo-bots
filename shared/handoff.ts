import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { BOT_LABEL } from "./bot";

export const ASKED_BY_LABEL = "paseo-bots.asked-by";
export const ASKED_IN_LABEL = "paseo-bots.asked-in";
export const ASK_NOTIFY_LABEL = "paseo-bots.notify";
export const HANDOFF_REQUEST_METADATA = "paseo-bots.handoff-request";
export const HandoffRequestSchema = z.object({
  requesterBotId: z.string().min(1).max(200),
  requesterAgentId: z.string().min(1).max(200),
  notify: z.boolean(),
  requestId: z.string().min(1).max(200).optional(),
});
export type HandoffRequest = z.infer<typeof HandoffRequestSchema>;

/** Serializes a handoff request into a plain JSON object suitable for agent metadata. */
export function handoffRequestMetadata(request: HandoffRequest): Record<string, string | boolean> {
  const value: Record<string, string | boolean> = {
    requesterBotId: request.requesterBotId,
    requesterAgentId: request.requesterAgentId,
    notify: request.notify,
  };
  if (request.requestId) value.requestId = request.requestId;
  return value;
}

/** Whether two handoff requests refer to the same delegation request. */
export function sameHandoffRequest(
  a: Pick<HandoffRequest, "requesterBotId" | "requesterAgentId" | "requestId">,
  b: Pick<HandoffRequest, "requesterBotId" | "requesterAgentId" | "requestId">,
): boolean {
  if (a.requestId || b.requestId) return a.requestId === b.requestId;
  return a.requesterBotId === b.requesterBotId && a.requesterAgentId === b.requesterAgentId;
}

/**
 * External handoff reporting markers for project agents and workspaces (including non-bot agents).
 * Resolution priority: agent metadata > agent labels > workspace metadata.
 * Setting `reportOnFinish: false` (metadata) or `"false"` (agent label) disables reporting.
 */
export const REPORT_TO_LABEL = "paseo-bots.report-to";
export const REPORT_TO_BOT_LABEL = "paseo-bots.report-to-bot";
export const REPORT_ON_FINISH_LABEL = "paseo-bots.report-on-finish";
export const REPORT_TO_AGENT_METADATA = "reportToAgentId";
export const REPORT_TO_BOT_METADATA = "reportToBotId";
export const REPORT_ON_FINISH_METADATA = "reportOnFinish";

export interface ExternalHandoffTarget {
  requesterAgentId: string;
  requesterBotId: string | null;
}

const ExternalIdSchema = z.string().trim().min(1).max(200);

function hasDeclaredValue(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  return typeof value !== "string" || value.trim().length > 0;
}

function parseExternalTarget(
  agentId: unknown,
  botId: unknown,
): { state: "none" } | { state: "invalid" } | { state: "target"; target: ExternalHandoffTarget } {
  if (!hasDeclaredValue(agentId)) return { state: "none" };
  const requesterAgent = ExternalIdSchema.safeParse(agentId);
  if (!requesterAgent.success) return { state: "invalid" };
  if (botId === undefined || botId === null || botId === "") {
    return { state: "target", target: { requesterAgentId: requesterAgent.data, requesterBotId: null } };
  }
  const requesterBot = ExternalIdSchema.safeParse(botId);
  if (!requesterBot.success) return { state: "invalid" };
  return { state: "target", target: { requesterAgentId: requesterAgent.data, requesterBotId: requesterBot.data } };
}

/** Whether reporting is explicitly disabled on the agent (also suppresses workspace fallback). */
export function externalHandoffDisabled(
  labels: Record<string, string> | undefined,
  agentMetadata?: Readonly<Record<string, unknown>>,
): boolean {
  if (agentMetadata?.[REPORT_ON_FINISH_METADATA] === false) return true;
  if (agentMetadata?.[REPORT_ON_FINISH_METADATA] === true) return false;
  return labels?.[REPORT_ON_FINISH_LABEL] === "false";
}

/** Resolve an external handoff target from agent markers alone, distinguishing unset from invalid/disabled. */
export function externalHandoffFromAgent(
  labels: Record<string, string> | undefined,
  agentMetadata?: Readonly<Record<string, unknown>>,
): { state: "disabled" | "invalid" | "none" } | { state: "target"; target: ExternalHandoffTarget } {
  if (externalHandoffDisabled(labels, agentMetadata)) return { state: "disabled" };
  const fromMeta = parseExternalTarget(agentMetadata?.[REPORT_TO_AGENT_METADATA], agentMetadata?.[REPORT_TO_BOT_METADATA]);
  if (fromMeta.state !== "none") return fromMeta;
  return parseExternalTarget(labels?.[REPORT_TO_LABEL], labels?.[REPORT_TO_BOT_LABEL]);
}

/** Resolve an external handoff target: agent metadata > agent labels > workspace metadata. */
export function externalHandoffTarget(
  labels: Record<string, string> | undefined,
  agentMetadata?: Readonly<Record<string, unknown>>,
  workspaceMetadata?: Readonly<Record<string, unknown>>,
): ExternalHandoffTarget | null {
  const fromAgent = externalHandoffFromAgent(labels, agentMetadata);
  if (fromAgent.state === "target") return fromAgent.target;
  if (fromAgent.state !== "none") return null;
  if (!workspaceMetadata || workspaceMetadata[REPORT_ON_FINISH_METADATA] === false) return null;
  const fromWorkspace = parseExternalTarget(workspaceMetadata[REPORT_TO_AGENT_METADATA], workspaceMetadata[REPORT_TO_BOT_METADATA]);
  return fromWorkspace.state === "target" ? fromWorkspace.target : null;
}

/** Labels identify the delegating bot permanently; metadata routes a later request. */
export function handoffRequest(labels: Record<string, string> | undefined, metadata?: Readonly<Record<string, unknown>>): HandoffRequest | null {
  if (!labels?.[BOT_LABEL] || !labels[ASKED_BY_LABEL]) return null;
  if (metadata?.[HANDOFF_REQUEST_METADATA] !== undefined) {
    const parsed = HandoffRequestSchema.safeParse(metadata[HANDOFF_REQUEST_METADATA]);
    return parsed.success && parsed.data.requesterBotId === labels[ASKED_BY_LABEL] ? parsed.data : null;
  }
  return labels[ASKED_IN_LABEL] ? { requesterBotId: labels[ASKED_BY_LABEL]!, requesterAgentId: labels[ASKED_IN_LABEL]!, notify: labels[ASK_NOTIFY_LABEL] === "true" } : null;
}

export const HandoffStatusSchema = z.object({
  state: z.enum(["running", "permission", "error", "finished", "archived"]),
  reply: z.string().max(6000),
  error: z.string().max(1000).nullable(),
});
export type HandoffStatus = z.infer<typeof HandoffStatusSchema>;
export const HandoffCardSchema = z.object({
  requesterBotId: z.string().min(1).max(200),
  requesterAgentId: z.string().min(1).max(200),
  targetBotId: z.string().min(1).max(200),
  targetAgentId: z.string().min(1).max(200),
  targetName: z.string().min(1).max(200),
  request: z.string().max(600),
  createdAt: z.string(),
  status: HandoffStatusSchema,
});
export type HandoffCard = z.infer<typeof HandoffCardSchema>;
export const HANDOFF_CARD = { kind: "bot-handoff", version: 1 } as const;

export const handoffStatusRpc = defineRpc({
  name: "bots.handoffs.status",
  input: z.object({ requesterAgentId: z.string().min(1).max(200), targetAgentId: z.string().min(1).max(200) }).strict(),
  output: z.object({ status: HandoffStatusSchema.nullable() }),
});

export function handoffSearchText(card: HandoffCard): string {
  return [card.targetName, card.request, card.status.reply, card.status.error ?? ""].join("\n");
}
