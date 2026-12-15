// Timeline items other plugins append (type "plugin"). Paseo draws them with the
// owning plugin's timeline renderer, which a plugin can't reach from its own
// views, so Bots shows a read-only summary instead of dropping them (#38).
// Pure and React-free, so it's unit tested.

/** Follow-up's "Needs you" card (paseo-follow-up shared/brief.ts: BRIEF_KIND, BRIEF_VERSION). */
const FOLLOW_UP_PLUGIN = "follow-up";
const BRIEF_KIND = "brief";
const BRIEF_VERSION = 1;
const ANSWER_PREFIX = "Follow-up answer";

export const BRIEF_OTHER = "other";
export const BRIEF_OTHER_LABEL = "Something else";
export const isBriefOther = (choice: string | null | undefined): boolean => choice === BRIEF_OTHER;

const TITLE_CHARS = 300;
const DETAIL_CHARS = 1200;
const MAX_DECISIONS = 6;
const MAX_OPTIONS = 8;

export interface PluginItemOption {
  letter: string;
  label: string;
  consequence: string | null;
  recommended: boolean;
  chosen: boolean;
}

export interface PluginItemDecision {
  id: string;
  question: string;
  options: PluginItemOption[];
  chosen: string | null;
  /** The developer's own answer, when they picked "something else". */
  words: string | null;
}

export interface PluginItemCard {
  id: string | null;
  pluginId: string;
  /** The item's kind as the plugin names it ("brief", …). */
  itemKind: string;
  /** For Follow-up briefs: decision, action, review, permission, done, … */
  briefKind: string | null;
  /** For Follow-up briefs: open, answered, signed or superseded. */
  state: string | null;
  title: string;
  detail: string | null;
  decisions: PluginItemDecision[];
  /** How an answered card collapsed ("You picked A · …"). */
  outcome: string | null;
}

export interface BriefReplyDraft {
  picks: Readonly<Record<string, string>>;
  otherWords?: Readonly<Record<string, string>>;
  note?: string;
}

type Data = Record<string, unknown>;

const isObject = (value: unknown): value is Data => typeof value === "object" && value !== null && !Array.isArray(value);

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > max ? `${trimmed.slice(0, max).trimEnd()}…` : trimmed;
}

function firstText(data: Data, keys: readonly string[], max: number): string | null {
  for (const key of keys) {
    const found = text(data[key], max);
    if (found) return found;
  }
  return null;
}

function briefDecisions(value: unknown): PluginItemDecision[] {
  if (!Array.isArray(value)) return [];
  const decisions: PluginItemDecision[] = [];
  for (const raw of value.slice(0, MAX_DECISIONS)) {
    if (!isObject(raw)) continue;
    const question = text(raw.question, TITLE_CHARS);
    if (!question) continue;
    const id = text(raw.id, 40) ?? `D${decisions.length + 1}`;
    const recommend = typeof raw.recommend === "string" ? raw.recommend.trim() : null;
    const chosen = typeof raw.chosen === "string" && raw.chosen.trim() ? raw.chosen.trim() : null;
    const options = (Array.isArray(raw.options) ? raw.options : []).slice(0, MAX_OPTIONS).flatMap((option) => {
      if (!isObject(option)) return [];
      const label = text(option.label, TITLE_CHARS);
      if (!label) return [];
      const letter = typeof option.letter === "string" ? option.letter.trim() : "";
      const consequence = text(option.consequence, DETAIL_CHARS);
      return [{ letter, label, consequence, recommended: !!letter && letter === recommend, chosen: !!letter && letter === chosen }];
    });
    decisions.push({ id, question, options, chosen, words: text(raw.words, DETAIL_CHARS) });
  }
  return decisions;
}

function followUpBrief(data: Data, itemId: string | null): PluginItemCard | null {
  const title = text(data.ask, TITLE_CHARS);
  if (!title) return null;
  return {
    id: text(data.id, 120) ?? itemId,
    pluginId: FOLLOW_UP_PLUGIN,
    itemKind: BRIEF_KIND,
    briefKind: typeof data.kind === "string" ? data.kind : null,
    state: typeof data.state === "string" ? data.state : null,
    title,
    detail: text(data.context, DETAIL_CHARS),
    decisions: briefDecisions(data.decisions),
    outcome: text(data.outcome, TITLE_CHARS),
  };
}

/**
 * A summary of another plugin's timeline item, or null when there's nothing a person
 * could read in it (bookkeeping items stay hidden, as they would in Paseo without a renderer).
 */
export function foreignPluginCard(item: Readonly<Record<string, unknown>>): PluginItemCard | null {
  const pluginId = typeof item.pluginId === "string" ? item.pluginId : "";
  const itemKind = typeof item.kind === "string" ? item.kind : "";
  if (!pluginId || !itemKind || !isObject(item.data)) return null;
  const itemId = text(item.id, 120);
  const data = item.data;
  if (pluginId === FOLLOW_UP_PLUGIN && itemKind === BRIEF_KIND) {
    return item.version === BRIEF_VERSION ? followUpBrief(data, itemId) : null;
  }
  const title = firstText(data, ["title", "ask", "headline", "summary", "message", "text"], TITLE_CHARS);
  if (!title) return null;
  const detail = firstText(data, ["detail", "description", "body", "context"], DETAIL_CHARS);
  return { id: itemId, pluginId, itemKind, briefKind: null, state: null, title, detail: detail === title ? null : detail, decisions: [], outcome: null };
}

/** Strips parentheses and line breaks so Follow-up parses `(title): ` unambiguously. */
export function answerTitle(value: string): string {
  return value.replace(/\)/g, "").replace(/[(\n]/g, " ").replace(/\s+/g, " ").trim();
}

/** Formats a single-decision Follow-up answer message matching paseo-follow-up's briefAnswer(). */
export function briefAnswer(id: string, question: string, letter: string, label: string, words?: string): string {
  const title = answerTitle(question).slice(0, 80);
  if (isBriefOther(letter)) {
    return `${ANSWER_PREFIX} ${id} (${title}): ${BRIEF_OTHER_LABEL} — "${(words ?? "").trim()}"\nNone of your options: the developer's own answer is in the quotes.`;
  }
  const note = words?.trim() ? `\nThe developer added: ${words.trim()}` : "";
  return `${ANSWER_PREFIX} ${id} (${title}): ${letter} — ${label}${note}\nContinue with this choice.`;
}

/** Formats a multi-decision Follow-up answer message matching paseo-follow-up's briefAnswers(). */
export function briefAnswers(
  ask: string,
  decisions: readonly { id: string; question: string; options: readonly { letter: string; label: string }[] }[],
  picks: Readonly<Record<string, string>>,
  words: Readonly<Record<string, string>> = {},
): string {
  const clean = (value: string) => answerTitle(value).slice(0, 80);
  const asked = decisions.filter((d) => d.options.length > 0);
  const other = (d: (typeof asked)[number]) =>
    isBriefOther(picks[d.id]) && words[d.id]?.trim() ? `${BRIEF_OTHER_LABEL} — "${words[d.id]!.replace(/\s+/g, " ").trim()}"` : null;
  const picked = (d: (typeof asked)[number]) => {
    const option = d.options.find((o) => o.letter === picks[d.id]);
    return other(d) ?? (option ? `${option.letter} — ${option.label}` : null);
  };
  const summary = asked
    .map((d, index) => {
      const choice = picked(d);
      return `${index + 1}. ${other(d) ? BRIEF_OTHER_LABEL : choice ?? "skipped"}`;
    })
    .join(" · ");
  const lines = [`${ANSWER_PREFIX} ${asked.map((d) => d.id).join(", ")} (${clean(ask)}): ${summary}`];
  for (const d of asked) {
    const choice = picked(d);
    lines.push(choice ? `${d.id} (${clean(d.question)}): ${choice}` : `${d.id} (${clean(d.question)}): skipped — not answered yet; ask again if it still matters.`);
    if (choice && !isBriefOther(picks[d.id]) && words[d.id]?.trim()) {
      lines.push(`${d.id} note: ${words[d.id]!.replace(/\s+/g, " ").trim()}`);
    }
  }
  const skipped = asked.filter((d) => !picked(d));
  lines.push(
    skipped.length
      ? `Continue with the answered ones; ${skipped.map((d) => d.id).join(" and ")} ${skipped.length === 1 ? "is" : "are"} still open. The answers are already recorded.`
      : "Continue with these choices. The answers are already recorded.",
  );
  return lines.join("\n");
}

/** Validates current picks/words/note on a brief card and formats the message to send, or null if incomplete. */
export function buildBriefReply(card: Pick<PluginItemCard, "title" | "decisions">, draft: BriefReplyDraft): string | null {
  const asked = card.decisions.filter((d) => d.options.length > 0);
  if (asked.length === 0) return null;

  for (const d of asked) {
    const choice = draft.picks[d.id];
    if (!choice) continue;
    if (isBriefOther(choice)) {
      if (!(draft.otherWords?.[d.id] ?? "").trim()) return null;
    } else if (!d.options.some((o) => o.letter === choice)) {
      return null;
    }
  }

  const answered = asked.filter((d) => Boolean(draft.picks[d.id]));
  if (answered.length === 0) return null;

  const note = draft.note?.trim() ?? "";
  if (asked.length === 1) {
    const decision = asked[0]!;
    const choice = draft.picks[decision.id]!;
    if (isBriefOther(choice)) {
      const own = draft.otherWords![decision.id]!.trim();
      return briefAnswer(decision.id, decision.question, BRIEF_OTHER, BRIEF_OTHER_LABEL, note ? `${own}\n${note}` : own);
    }
    const option = decision.options.find((o) => o.letter === choice)!;
    return briefAnswer(decision.id, decision.question, option.letter, option.label, note || undefined);
  }

  const words: Record<string, string> = {};
  for (const d of answered) {
    if (isBriefOther(draft.picks[d.id])) {
      words[d.id] = draft.otherWords![d.id]!.trim();
    }
  }
  if (note) {
    const letterTarget = [...answered].reverse().find((d) => !isBriefOther(draft.picks[d.id]));
    if (letterTarget) {
      words[letterTarget.id] = note;
    } else {
      const last = answered[answered.length - 1]!;
      words[last.id] = `${words[last.id]} (${note})`;
    }
  }
  return briefAnswers(card.title, asked, draft.picks, words);
}

/** What find-in-chat matches in a plugin card. */
export function pluginItemSearchText(card: PluginItemCard): string {
  return [
    card.title,
    card.detail ?? "",
    card.outcome ?? "",
    ...card.decisions.flatMap((decision) => [
      decision.question,
      decision.words ?? "",
      ...decision.options.flatMap((option) => [option.label, option.consequence ?? ""]),
    ]),
  ].join("\n");
}
