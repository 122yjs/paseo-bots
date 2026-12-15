import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Markdown, SettingsAction, SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useStrings } from "../../i18n";
import { chatStrings } from "../../i18n/chat";
import { errorText, useHover, withAlpha } from "../../native";
import { FormTextArea, StatusBadge, TextAreaField } from "../../panel/controls";
import { ui } from "../../typography";
import {
  BRIEF_OTHER,
  buildBriefReply,
  isBriefOther,
  type PluginItemCard as Card,
  type PluginItemDecision,
} from "./plugin-items";

type Colors = PluginTheme["colors"];

const FALLBACK_COLORS: Colors = {
  surface0: "#111111",
  surface1: "#18181b",
  surface2: "#222226",
  border: "#2e2e34",
  foreground: "#f4f4f5",
  foregroundMuted: "#a1a1aa",
  accent: "#3b82f6",
  accentForeground: "#ffffff",
  statusSuccess: "#22c55e",
  statusWarning: "#f59e0b",
  statusDanger: "#ef4444",
};

const BRIEF_KINDS = {
  decision: "pluginItem.kinds.decision",
  action: "pluginItem.kinds.action",
  review: "pluginItem.kinds.review",
  reviewers: "pluginItem.kinds.review",
  permission: "pluginItem.kinds.permission",
  paused: "pluginItem.kinds.paused",
  error: "pluginItem.kinds.error",
  done: "pluginItem.kinds.done",
} as const;

function optionsHint(decision: PluginItemDecision, recommended: string, chosen: string): string {
  const lines = decision.options.map((option) => {
    const marks = [option.chosen ? chosen : null, option.recommended ? recommended : null].filter(Boolean);
    return `${option.letter ? `${option.letter}. ` : ""}${option.label}${marks.length ? ` (${marks.join(", ")})` : ""}`;
  });
  if (decision.words) lines.push(decision.words);
  return lines.join("\n");
}

function initialPicks(decisions: readonly PluginItemDecision[]): Record<string, string> {
  const picks: Record<string, string> = {};
  for (const decision of decisions) {
    if (decision.options.length === 0 || !decision.chosen) continue;
    if (isBriefOther(decision.chosen) || decision.options.some((option) => option.letter === decision.chosen)) {
      picks[decision.id] = decision.chosen;
    }
  }
  return picks;
}

function initialOtherWords(decisions: readonly PluginItemDecision[]): Record<string, string> {
  const words: Record<string, string> = {};
  for (const decision of decisions) {
    if (isBriefOther(decision.chosen) && decision.words) words[decision.id] = decision.words;
  }
  return words;
}

/**
 * Another plugin's timeline card. Open Follow-up decision briefs with an agent target
 * can be answered inline; all other cards stay read-only with an optional jump to Paseo.
 */
export function PluginItemCard({
  card,
  colors,
  compact = false,
  onOpenInPaseo,
  onSend,
}: {
  card: Card;
  colors?: Colors;
  compact?: boolean;
  onOpenInPaseo?(): void;
  onSend?(text: string): Promise<void>;
}) {
  const t = useStrings(chatStrings);
  const brief = card.itemKind === "brief" && card.pluginId === "follow-up";
  const kind = card.briefKind && card.briefKind in BRIEF_KINDS ? t(BRIEF_KINDS[card.briefKind as keyof typeof BRIEF_KINDS]) : null;
  const title = brief ? (kind ? t("pluginItem.needsYouKind", { kind }) : t("pluginItem.needsYou")) : t("pluginItem.fromPlugin", { plugin: card.pluginId });
  const open = card.state === null || card.state === "open";
  const hasInteractiveDecisions = card.decisions.some((decision) => decision.options.length > 0);

  if (brief && open && hasInteractiveDecisions && onSend) {
    return (
      <InteractiveBriefCard
        key={card.id ?? card.title}
        card={card}
        title={title}
        colors={colors ?? FALLBACK_COLORS}
        compact={compact}
        onOpenInPaseo={onOpenInPaseo}
        onSend={onSend}
      />
    );
  }

  return (
    <SettingsSection title={title}>
      <SettingsCard>
        <View style={{ padding: 16 }}>
          <Markdown>{card.title}</Markdown>
          {card.detail ? <View style={{ marginTop: 8 }}><Markdown>{card.detail}</Markdown></View> : null}
        </View>
        {card.decisions.map((decision, index) => (
          <SettingsRow key={`${index}:${decision.question}`} label={decision.question} hint={optionsHint(decision, t("pluginItem.recommended"), t("pluginItem.chosen")) || undefined} />
        ))}
        {card.outcome ? <SettingsRow label={t("pluginItem.outcome")} hint={card.outcome} /> : null}
        {onOpenInPaseo ? (
          <SettingsAction label={open ? t("pluginItem.answerInPaseo") : t("pluginItem.seeInPaseo")} actionLabel={t("pluginItem.openInPaseo")} onPress={onOpenInPaseo} />
        ) : open ? (
          <SettingsRow label={t("pluginItem.readOnly")} hint={t("pluginItem.readOnlyHint")} />
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}

function InteractiveBriefCard({
  card,
  title,
  colors,
  compact,
  onOpenInPaseo,
  onSend,
}: {
  card: Card;
  title: string;
  colors: Colors;
  compact: boolean;
  onOpenInPaseo?(): void;
  onSend(text: string): Promise<void>;
}) {
  const t = useStrings(chatStrings);
  const [picks, setPicks] = useState<Record<string, string>>(() => initialPicks(card.decisions));
  const [otherWords, setOtherWords] = useState<Record<string, string>>(() => initialOtherWords(card.decisions));
  const [note, setNote] = useState("");
  const [sendState, setSendState] = useState<"idle" | "sending" | "sent">("idle");
  const [sendError, setSendError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const askedDecisions = card.decisions.filter((decision) => decision.options.length > 0);
  const multi = askedDecisions.length > 1;
  const locked = sendState === "sending" || sendState === "sent";
  const reply = buildBriefReply(card, { picks, otherWords, note });
  const hasEmptyOther = askedDecisions.some((decision) => isBriefOther(picks[decision.id]) && !(otherWords[decision.id] ?? "").trim());

  const selectChoice = (decisionId: string, choice: string) => {
    if (locked) return;
    setSendError(null);
    setPicks((prev) => {
      if (multi && prev[decisionId] === choice) {
        const { [decisionId]: _, ...rest } = prev;
        return rest;
      }
      return { ...prev, [decisionId]: choice };
    });
  };

  const handleSend = async () => {
    if (inFlight.current || locked || !reply) return;
    inFlight.current = true;
    setSendState("sending");
    setSendError(null);
    try {
      await onSend(reply);
      setSendState("sent");
    } catch (error) {
      setSendError(errorText(error) || t("pluginItem.sendFailed"));
      setSendState("idle");
    } finally {
      inFlight.current = false;
    }
  };

  const statusHint =
    sendState === "sent"
      ? t("pluginItem.sentHint")
      : hasEmptyOther
        ? t("pluginItem.otherHint")
        : reply
          ? t("pluginItem.readyHint")
          : t("pluginItem.sendHint");

  const actionLabel =
    sendState === "sending"
      ? t("common.sending")
      : sendState === "sent"
        ? t("pluginItem.sent")
        : sendError
          ? t("common.retry")
          : t("pluginItem.sendToAgent");

  let askedIndex = 0;

  return (
    <SettingsSection title={title}>
      <SettingsCard>
        <View style={{ padding: 16 }}>
          <Markdown>{card.title}</Markdown>
          {card.detail ? <View style={{ marginTop: 8 }}><Markdown>{card.detail}</Markdown></View> : null}
        </View>
        {card.decisions.map((decision, index) => {
          if (decision.options.length === 0) {
            return <SettingsRow key={`${index}:${decision.id}`} label={decision.question} hint={decision.words ?? undefined} />;
          }
          askedIndex += 1;
          const selectedChoice = picks[decision.id];
          const questionTitle = multi ? `${askedIndex}. ${decision.question}` : decision.question;
          return (
            <View key={`${index}:${decision.id}`} style={{ paddingHorizontal: 16, paddingVertical: 14, gap: 10 }}>
              <Text style={{ fontSize: ui(14), fontWeight: "600", color: colors.foreground }}>{questionTitle}</Text>
              <View
                accessibilityRole="radiogroup"
                accessibilityLabel={decision.question}
                style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 8, overflow: "hidden" }}
              >
                {decision.options.map((option, optionIndex) => (
                  <View key={`${option.letter}:${option.label}`} style={optionIndex > 0 ? { borderTopWidth: 1, borderTopColor: colors.border } : undefined}>
                    <DecisionOptionRow
                      colors={colors}
                      compact={compact}
                      letter={option.letter}
                      label={option.label}
                      consequence={option.consequence}
                      recommended={option.recommended}
                      recommendedLabel={t("pluginItem.recommendedBadge")}
                      selected={selectedChoice === option.letter}
                      disabled={locked}
                      onPress={() => selectChoice(decision.id, option.letter)}
                    />
                  </View>
                ))}
                <View style={{ borderTopWidth: 1, borderTopColor: colors.border }}>
                  <DecisionOptionRow
                    colors={colors}
                    compact={compact}
                    own
                    label={t("pluginItem.somethingElse")}
                    selected={isBriefOther(selectedChoice)}
                    disabled={locked}
                    onPress={() => selectChoice(decision.id, BRIEF_OTHER)}
                  />
                </View>
              </View>
              {isBriefOther(selectedChoice) ? (
                <FormTextArea
                  colors={colors}
                  minHeight={64}
                  maxLength={2000}
                  editable={!locked}
                  accessibilityLabel={t("pluginItem.otherLabel")}
                  placeholder={t("pluginItem.otherPlaceholder")}
                  value={otherWords[decision.id] ?? ""}
                  onChangeText={(value) => {
                    setSendError(null);
                    setOtherWords((prev) => ({ ...prev, [decision.id]: value }));
                  }}
                />
              ) : null}
            </View>
          );
        })}
        <TextAreaField
          colors={colors}
          label={t("pluginItem.noteLabel")}
          placeholder={t("pluginItem.notePlaceholder")}
          value={note}
          editable={!locked}
          minHeight={64}
          maxLength={2000}
          onChangeText={(value) => {
            setSendError(null);
            setNote(value);
          }}
        />
        {sendError ? <SettingsRow label={t("pluginItem.sendFailed")} error={sendError} /> : null}
        <SettingsAction
          label={statusHint}
          actionLabel={actionLabel}
          disabled={!reply || locked}
          onPress={() => void handleSend()}
        />
        {onOpenInPaseo ? (
          <SettingsAction label={t("pluginItem.seeInPaseo")} actionLabel={t("pluginItem.openInPaseo")} onPress={onOpenInPaseo} />
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}

function DecisionOptionRow({
  colors,
  compact,
  letter,
  own = false,
  label,
  consequence,
  recommended = false,
  recommendedLabel,
  selected,
  disabled,
  onPress,
}: {
  colors: Colors;
  compact: boolean;
  letter?: string;
  own?: boolean;
  label: string;
  consequence?: string | null;
  recommended?: boolean;
  recommendedLabel?: string;
  selected: boolean;
  disabled: boolean;
  onPress(): void;
}) {
  const { hovered, hoverProps } = useHover();
  const a11yLabel = `${letter ? `${letter}. ` : ""}${label}${recommended && recommendedLabel ? ` (${recommendedLabel})` : ""}${consequence ? `. ${consequence}` : ""}`;
  return (
    <Pressable
      accessibilityRole="radio"
      aria-checked={selected}
      accessibilityState={{ checked: selected, disabled }}
      accessibilityLabel={a11yLabel}
      disabled={disabled}
      onPress={onPress}
      {...hoverProps}
      style={({ pressed }) => ({
        position: "relative",
        flexDirection: "row",
        alignItems: consequence ? "flex-start" : "center",
        gap: 10,
        paddingHorizontal: 12,
        paddingVertical: compact ? 12 : 10,
        minHeight: compact ? 44 : 38,
        opacity: disabled ? 0.65 : 1,
        backgroundColor: selected
          ? withAlpha(colors.accent, 0.08)
          : pressed
            ? colors.surface2
            : hovered && !disabled
              ? colors.surface1
              : "transparent",
      })}
    >
      {selected ? (
        <View style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 3, backgroundColor: colors.accent }} />
      ) : null}
      <View
        style={{
          width: 22,
          height: 22,
          borderRadius: 6,
          borderWidth: 1,
          borderColor: selected ? colors.accent : colors.border,
          backgroundColor: selected ? colors.accent : colors.surface1,
          alignItems: "center",
          justifyContent: "center",
          marginTop: consequence ? 1 : 0,
        }}
      >
        {own ? (
          <Icon name="PenLine" size={12} color={selected ? colors.accentForeground : colors.foregroundMuted} />
        ) : (
          <Text style={{ fontSize: ui(12), fontWeight: "700", color: selected ? colors.accentForeground : colors.foreground }}>
            {letter}
          </Text>
        )}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Text style={{ flexShrink: 1, fontSize: ui(compact ? 14 : 13), fontWeight: "600", color: colors.foreground }}>
            {label}
          </Text>
          {recommended && recommendedLabel ? <StatusBadge colors={colors} label={recommendedLabel} variant="success" /> : null}
        </View>
        {consequence ? (
          <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{consequence}</Text>
        ) : null}
      </View>
    </Pressable>
  );
}
