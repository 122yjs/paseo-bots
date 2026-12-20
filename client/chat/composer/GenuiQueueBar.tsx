import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { clearQueue, queueOf, setQueued, useReplyQueue } from "paseo-plugin-genui/client/reply-queue";
import { composeReply } from "paseo-plugin-genui/shared/logic/reply";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useStrings } from "../../i18n";
import { chatStrings } from "../../i18n/chat";
import { errorText } from "../../native";
import { ui } from "../../typography";
import type { GenuiDraft } from "../stream/GenuiBlock";

/** Card feedback stays separate from the composer's automatically sent messages. */
export function GenuiQueueBar({ agentId, colors, onDraft, onFocusInput }: GenuiDraft & {
  agentId: string;
  colors: PluginTheme["colors"];
}) {
  const t = useStrings(chatStrings);
  const toast = useToast();
  const queue = useReplyQueue(agentId);
  const [busy, setBusy] = useState(false);
  if (!queue.length) return null;

  const insert = async () => {
    const text = composeReply(queueOf(agentId).map((item) => item.text), null);
    if (!text) return;
    setBusy(true);
    try {
      await onDraft(text);
      await onFocusInput?.();
      clearQueue(agentId);
    } catch (error) {
      toast.error(t("interaction.replyFailed", { error: errorText(error) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: 4, padding: 8, backgroundColor: colors.surface1, borderRadius: 12, borderWidth: 1, borderColor: colors.border }}>
      <ScrollView horizontal keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 6 }}>
        {queue.map((item) => (
          <View key={item.id} style={{ flexDirection: "row", alignItems: "center", borderRadius: 8, backgroundColor: colors.surface2, paddingLeft: 10 }}>
            <Text numberOfLines={1} style={{ maxWidth: 200, color: colors.foreground, fontSize: ui(13) }}>{item.text}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("genui.removeFeedback", { text: item.text })}
              disabled={busy}
              onPress={() => setQueued(agentId, item.id, null)}
              style={{ width: 36, height: 36, alignItems: "center", justifyContent: "center" }}
            >
              <Icon name="X" size={14} color={colors.foregroundMuted} />
            </Pressable>
          </View>
        ))}
      </ScrollView>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <Text style={{ flexGrow: 1, color: colors.foregroundMuted, fontSize: ui(12) }}>{t("genui.feedback", { number: queue.length })}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("genui.clearFeedback")}
          disabled={busy}
          onPress={() => clearQueue(agentId)}
          style={{ minHeight: 36, justifyContent: "center", paddingHorizontal: 4 }}
        >
          <Text style={{ color: colors.foreground, fontSize: ui(13) }}>{t("genui.clearFeedback")}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("genui.putInInput")}
          disabled={busy}
          onPress={insert}
          style={{ minHeight: 36, justifyContent: "center", borderRadius: 8, paddingHorizontal: 10, backgroundColor: colors.accent }}
        >
          <Text style={{ color: colors.accentForeground, fontSize: ui(13), fontWeight: "600" }}>{t("genui.putInInput")}</Text>
        </Pressable>
      </View>
    </View>
  );
}
