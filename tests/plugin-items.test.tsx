import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildRows, findRows, layoutStream, type StreamEntry } from "../client/chat/stream/model";
import { briefAnswer, briefAnswers, foreignPluginCard } from "../client/chat/stream/plugin-items";
import { PluginItemCard } from "../client/chat/stream/PluginItemCard";

vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: "Icon",
  Markdown: "Markdown",
  SettingsAction: "SettingsAction",
  SettingsCard: "SettingsCard",
  SettingsRow: "SettingsRow",
  SettingsSection: "SettingsSection",
  TextInput: "TextInput",
}));
vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Platform: { OS: "web", select: (options: Record<string, unknown>) => options.web ?? options.default },
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
  useWindowDimensions: () => ({ width: 800, height: 600 }),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let seq = 0;
function entry(item: StreamEntry["item"], options: { at?: number; turnId?: string } = {}): StreamEntry {
  const start = ++seq;
  return { provider: "claude", item, timestamp: new Date(options.at ?? 0).toISOString(), seqStart: start, seqEnd: start, ...(options.turnId ? { turnId: options.turnId } : {}) };
}

/** A Follow-up "Needs you" decision brief as paseo-follow-up 2.8 appends it. */
const brief = (overrides: Record<string, unknown> = {}) => ({
  id: "brief:t1",
  turnId: "t1",
  source: "agent",
  kind: "decision",
  ask: "Pick a storage layout for uploads",
  state: "open",
  context: "Both work; the second costs more.",
  decisions: [
    {
      id: "Q1",
      question: "Where should uploads live?",
      options: [
        { letter: "A", label: "One shared bucket", consequence: null },
        { letter: "B", label: "Per-tenant buckets", consequence: "More IAM work" },
      ],
      recommend: "B",
      chosen: null,
      words: null,
    },
  ],
  facts: [],
  links: [],
  moves: [],
  outcome: null,
  ...overrides,
});
const briefItem = (data: Record<string, unknown>, id = "brief:t1") => ({ type: "plugin", pluginId: "follow-up", id, kind: "brief", version: 1, data });

describe("foreignPluginCard", () => {
  it("summarizes a Follow-up brief: ask, context, decisions with the recommended option", () => {
    const card = foreignPluginCard(briefItem(brief()));
    expect(card).toMatchObject({ id: "brief:t1", pluginId: "follow-up", itemKind: "brief", briefKind: "decision", state: "open", title: "Pick a storage layout for uploads", detail: "Both work; the second costs more." });
    expect(card!.decisions).toEqual([
      {
        id: "Q1",
        question: "Where should uploads live?",
        options: [
          { letter: "A", label: "One shared bucket", consequence: null, recommended: false, chosen: false },
          { letter: "B", label: "Per-tenant buckets", consequence: "More IAM work", recommended: true, chosen: false },
        ],
        chosen: null,
        words: null,
      },
    ]);
  });

  it("drops briefs of an unknown version or without an ask", () => {
    expect(foreignPluginCard({ ...briefItem(brief()), version: 2 })).toBeNull();
    expect(foreignPluginCard(briefItem(brief({ ask: "  " })))).toBeNull();
  });

  it("shows other plugins' items with a readable title and hides bookkeeping ones", () => {
    expect(foreignPluginCard({ type: "plugin", pluginId: "notes", kind: "note", version: 3, data: { title: "Saved to Notes", detail: "Meeting recap" } }))
      .toMatchObject({ pluginId: "notes", itemKind: "note", title: "Saved to Notes", detail: "Meeting recap", decisions: [] });
    expect(foreignPluginCard({ type: "plugin", pluginId: "tracker", kind: "cursor", version: 1, data: { offset: 42 } })).toBeNull();
    expect(foreignPluginCard({ type: "plugin", pluginId: "tracker", kind: "cursor", version: 1, data: "text" })).toBeNull();
  });
});

describe("plugin item rows", () => {
  it("keeps a Follow-up card in the bot chat instead of dropping it (#38)", () => {
    const rows = buildRows([
      entry({ type: "user_message", text: "Set up uploads" }, { turnId: "t1" }),
      entry({ type: "assistant_message", text: "Two options, see the card." }, { at: 5000, turnId: "t1" }),
      entry(briefItem(brief()), { at: 6000, turnId: "t1" }),
    ], false);
    expect(rows.map((row) => row.kind)).toEqual(["user", "assistant", "plugin-item"]);
    expect(rows[2]!.key).toBe("plugin:follow-up:brief:t1");
    // The card stands apart: the response's footer stays on the assistant reply.
    const layout = layoutStream(rows, false);
    expect(layout.items[1]!.footer).toMatchObject({ copy: "Two options, see the card." });
    expect(findRows(layout.items, "per-tenant")).toEqual([2]);
  });

  it("updates a re-appended card in place", () => {
    const rows = buildRows([
      entry(briefItem(brief()), { at: 1000 }),
      entry({ type: "assistant_message", text: "ok" }, { at: 2000 }),
      entry(briefItem(brief({ state: "answered", outcome: "You picked B · Per-tenant buckets" })), { at: 3000 }),
    ], false);
    expect(rows.map((row) => row.kind)).toEqual(["plugin-item", "assistant"]);
    expect(rows[0]).toMatchObject({ timestamp: 1000, card: { state: "answered", outcome: "You picked B · Per-tenant buckets" } });
  });
});

describe("PluginItemCard", () => {
  let root: ReactTestRenderer | undefined;
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
  });

  it("shows the ask and options and offers Paseo's chat view to answer", async () => {
    const open = vi.fn();
    await act(async () => { root = create(<PluginItemCard card={foreignPluginCard(briefItem(brief()))!} onOpenInPaseo={open} />); });
    expect(root!.root.findByType("SettingsSection" as never).props.title).toBe("Needs you · Decision");
    const markdown = root!.root.findAllByType("Markdown" as never).map((node) => node.props.children);
    expect(markdown).toEqual(["Pick a storage layout for uploads", "Both work; the second costs more."]);
    const row = root!.root.findByType("SettingsRow" as never);
    expect(row.props).toMatchObject({ label: "Where should uploads live?", hint: "A. One shared bucket\nB. Per-tenant buckets (recommended)" });
    const action = root!.root.findByType("SettingsAction" as never);
    expect(action.props).toMatchObject({ label: "Answer this card in Paseo's chat view", actionLabel: "Open in Paseo" });
    action.props.onPress();
    expect(open).toHaveBeenCalledOnce();
  });

  it("says the card is read-only when the app can't open Paseo's chat view", async () => {
    await act(async () => { root = create(<PluginItemCard card={foreignPluginCard({ type: "plugin", pluginId: "notes", kind: "note", version: 1, data: { title: "Saved" } })!} />); });
    expect(root!.root.findByType("SettingsSection" as never).props.title).toBe("From notes");
    expect(root!.root.findAllByType("SettingsAction" as never)).toHaveLength(0);
    expect(root!.root.findByType("SettingsRow" as never).props.label).toBe("Read-only here");
  });

  it("lets the user pick an option, type in the always-open memo, and send once without duplicates", async () => {
    const onSend = vi.fn(async () => {});
    const onOpenInPaseo = vi.fn();
    await act(async () => {
      root = create(<PluginItemCard card={foreignPluginCard(briefItem(brief()))!} onOpenInPaseo={onOpenInPaseo} onSend={onSend} />);
    });

    const radios = () => root!.root.findAllByType("Pressable" as never).filter((node) => node.props.accessibilityRole === "radio");
    expect(radios().map((node) => node.props.accessibilityLabel)).toEqual([
      "A. One shared bucket",
      "B. Per-tenant buckets (Recommended). More IAM work",
      "Something else",
    ]);
    const texts = root!.root.findAllByType("Text" as never).map((node) => node.props.children);
    expect(texts).toContain("Recommended");
    expect(texts).toContain("More IAM work");

    // Memo input is open from initial mount without toggling "Add note".
    const inputs = root!.root.findAllByType("TextInput" as never);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]!.props.accessibilityLabel).toBe("Additional note (optional)");

    const sendAction = () => root!.root.findAllByType("SettingsAction" as never).find((node) => node.props.onPress !== onOpenInPaseo)!;
    expect(sendAction().props.disabled).toBe(true);

    await act(async () => {
      radios()[1]!.props.onPress();
      inputs[0]!.props.onChangeText("Keep existing IAM role");
    });
    expect(sendAction().props).toMatchObject({ actionLabel: "Send to agent", disabled: false });

    await act(async () => {
      sendAction().props.onPress();
      sendAction().props.onPress();
    });

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith(
      "Follow-up answer Q1 (Where should uploads live?): B — Per-tenant buckets\nThe developer added: Keep existing IAM role\nContinue with this choice.",
    );
    expect(sendAction().props).toMatchObject({ actionLabel: "Sent", disabled: true });
  });

  it("supports Something else free-text input and allows retry after send failure", async () => {
    const onSend = vi.fn<(_text: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("network offline"))
      .mockResolvedValueOnce();

    await act(async () => {
      root = create(<PluginItemCard card={foreignPluginCard(briefItem(brief()))!} onSend={onSend} />);
    });

    const radios = () => root!.root.findAllByType("Pressable" as never).filter((node) => node.props.accessibilityRole === "radio");
    const sendAction = () => root!.root.findByType("SettingsAction" as never);

    await act(async () => {
      radios()[2]!.props.onPress();
    });

    const inputs = () => root!.root.findAllByType("TextInput" as never);
    expect(inputs()).toHaveLength(2);
    expect(inputs()[0]!.props.placeholder).toBe("Write your answer (required)");
    expect(sendAction().props.disabled).toBe(true);

    await act(async () => {
      inputs()[0]!.props.onChangeText("Use Cloudflare R2");
    });
    expect(sendAction().props.disabled).toBe(false);

    await act(async () => {
      sendAction().props.onPress();
    });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(root!.root.findByType("SettingsRow" as never).props).toMatchObject({
      label: "Couldn't send answer",
      error: "network offline",
    });
    expect(sendAction().props).toMatchObject({ actionLabel: "Retry", disabled: false });

    await act(async () => {
      sendAction().props.onPress();
    });
    expect(onSend).toHaveBeenCalledTimes(2);
    expect(onSend).toHaveBeenLastCalledWith(
      "Follow-up answer Q1 (Where should uploads live?): Something else — \"Use Cloudflare R2\"\nNone of your options: the developer's own answer is in the quotes.",
    );
    expect(sendAction().props).toMatchObject({ actionLabel: "Sent", disabled: true });
  });

  it("keeps answered briefs read-only even when onSend is provided", async () => {
    const onSend = vi.fn(async () => {});
    const card = foreignPluginCard(briefItem(brief({ state: "answered", outcome: "You picked B · Per-tenant buckets" })))!;
    await act(async () => {
      root = create(<PluginItemCard card={card} onSend={onSend} />);
    });
    expect(root!.root.findAllByType("TextInput" as never)).toHaveLength(0);
    expect(root!.root.findAllByType("SettingsAction" as never)).toHaveLength(0);
    const rows = root!.root.findAllByType("SettingsRow" as never);
    expect(rows.map((node) => node.props)).toEqual([
      { label: "Where should uploads live?", hint: "A. One shared bucket\nB. Per-tenant buckets (recommended)" },
      { label: "Outcome", hint: "You picked B · Per-tenant buckets" },
    ]);
  });
});

describe("briefAnswer / briefAnswers", () => {
  it("formats single-decision letter picks, notes, and Something else identically to paseo-follow-up", () => {
    expect(briefAnswer("Q1", "Where (uploads)\nlive?", "B", "Per-tenant buckets")).toBe(
      "Follow-up answer Q1 (Where uploads live?): B — Per-tenant buckets\nContinue with this choice.",
    );
    expect(briefAnswer("Q1", "Where should uploads live?", "A", "One shared bucket", "Prefer eu-west")).toBe(
      "Follow-up answer Q1 (Where should uploads live?): A — One shared bucket\nThe developer added: Prefer eu-west\nContinue with this choice.",
    );
    expect(briefAnswer("Q1", "Where should uploads live?", "other", "Something else", "Use R2")).toBe(
      "Follow-up answer Q1 (Where should uploads live?): Something else — \"Use R2\"\nNone of your options: the developer's own answer is in the quotes.",
    );
  });

  it("formats multi-decision picks with notes, Something else, and skipped decisions", () => {
    const decisions = [
      { id: "D1", question: "Storage layout?", options: [{ letter: "A", label: "Shared" }, { letter: "B", label: "Per-tenant" }] },
      { id: "D2", question: "Retention?", options: [{ letter: "A", label: "30 days" }, { letter: "B", label: "90 days" }] },
      { id: "D3", question: "Region?", options: [{ letter: "A", label: "US" }, { letter: "B", label: "EU" }] },
    ];
    expect(
      briefAnswers(
        "Configure uploads (v2)",
        decisions,
        { D1: "A", D2: "other" },
        { D1: "Use prefix", D2: "180\ndays" },
      ),
    ).toBe(
      [
        "Follow-up answer D1, D2, D3 (Configure uploads v2): 1. A — Shared · 2. Something else · 3. skipped",
        "D1 (Storage layout?): A — Shared",
        "D1 note: Use prefix",
        "D2 (Retention?): Something else — \"180 days\"",
        "D3 (Region?): skipped — not answered yet; ask again if it still matters.",
        "Continue with the answered ones; D3 is still open. The answers are already recorded.",
      ].join("\n"),
    );
  });
});
