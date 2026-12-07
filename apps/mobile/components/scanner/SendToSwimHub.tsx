import React, { useRef, useState } from "react";
import { Alert, Linking, Modal, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import {
  buildScannerHandoffPayload,
  checkIsPremium,
  type ScannerHandoffPayload,
  SWIMHUB_FREE_PRACTICE_TIMES_PER_LOG,
} from "@swimhub-scanner/shared";
import { useAuth } from "@/contexts/AuthProvider";
import { supabase } from "@/lib/supabase";
import { useScanResultStore } from "@/stores/scanResultStore";
import { colors, spacing, radius, fontSize } from "@/theme";

const APP_STORE_URL = "https://apps.apple.com/app/id6756808731";
/** RLS・保護者トリガの拒否 (権限エラー) */
const PG_INSUFFICIENT_PRIVILEGE = "42501";
/** 主キー重複。同じ handoffId の再送なので成功扱い */
const PG_UNIQUE_VIOLATION = "23505";

type HandoffsTable = {
  insert: (row: { id: string } & ScannerHandoffPayload) => PromiseLike<{ error: { code?: string } | null }>;
};

/**
 * 結果表の下の「SwimHub に送る」。解析結果を scanner_handoffs に insert して本体アプリを開く。
 * 練習ログ (practices / practice_logs / practice_times) には書かない。保存は本体が行う。
 */
export const SendToSwimHub: React.FC = () => {
  const { t } = useTranslation();
  const router = useRouter();
  const { user, isGuest, subscription } = useAuth();
  const { menu, swimmers, handoffId } = useScanResultStore();
  const [sending, setSending] = useState(false);
  const [loginSheetVisible, setLoginSheetVisible] = useState(false);
  // state は再描画まで古いので、同じフレームの二重タップは ref で止める
  const sendingRef = useRef(false);

  if (!menu || swimmers.length === 0) return null;

  const showFreePlanNote =
    !checkIsPremium(subscription) &&
    menu.repCount * menu.setCount > SWIMHUB_FREE_PRACTICE_TIMES_PER_LOG;

  const confirmDroppedTimes = () =>
    new Promise<boolean>((resolve) => {
      Alert.alert(
        t("scannerHandoff.send"),
        t("scannerHandoff.extraTimesDropped"),
        [
          { text: t("common.cancel"), style: "cancel", onPress: () => resolve(false) },
          { text: t("scannerHandoff.continueSend"), onPress: () => resolve(true) },
        ],
        { onDismiss: () => resolve(false) },
      );
    });

  const openSwimHub = async (id: string) => {
    try {
      await Linking.openURL(`swimhub://scanner-result/${id}`);
    } catch {
      if (Platform.OS === "ios") {
        Alert.alert(t("scannerHandoff.appNotInstalledIos"), undefined, [
          { text: t("common.cancel"), style: "cancel" },
          { text: "App Store", onPress: () => void Linking.openURL(APP_STORE_URL).catch(() => {}) },
        ]);
      } else {
        Alert.alert(t("scannerHandoff.appNotInstalledAndroid"));
      }
    }
  };

  const send = async () => {
    if (!handoffId) return;
    const built = buildScannerHandoffPayload(menu, swimmers);
    if (!built.ok) {
      Alert.alert(t("scannerHandoff.invalidPayload"));
      return;
    }
    if (built.droppedTimes && !(await confirmDroppedTimes())) return;

    if (!supabase) {
      Alert.alert(t("scannerHandoff.sendFailed"));
      return;
    }
    try {
      // クライアントは Database 型を持たない (ReturnType<typeof createClient>) ため insert の引数が never になる。
      // 列 GRANT は id / menu / swimmers だけなので、その 3 列だけを型にする
      const table = supabase.from("scanner_handoffs") as unknown as HandoffsTable;
      const { error } = await table.insert({
        id: handoffId,
        menu: built.payload.menu,
        swimmers: built.payload.swimmers,
      });
      if (error && error.code !== PG_UNIQUE_VIOLATION) {
        Alert.alert(
          error.code === PG_INSUFFICIENT_PRIVILEGE
            ? t("scannerHandoff.permissionDenied")
            : t("scannerHandoff.sendFailed"),
        );
        return;
      }
    } catch {
      Alert.alert(t("scannerHandoff.sendFailed"));
      return;
    }
    await openSwimHub(handoffId);
  };

  const handlePress = async () => {
    if (isGuest) {
      setLoginSheetVisible(true);
      return;
    }
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    try {
      await send();
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const goTo = (path: "/(app)/login-method" | "/(app)/email-signup") => {
    setLoginSheetVisible(false);
    router.push(path);
  };

  return (
    <View style={styles.container}>
      <Pressable
        style={({ pressed }) => [
          styles.button,
          pressed && styles.buttonPressed,
          sending && styles.buttonDisabled,
        ]}
        onPress={handlePress}
        accessibilityRole="button"
        accessibilityState={{ disabled: sending }}
      >
        <Feather name="send" size={16} color={colors.white} />
        <Text style={styles.buttonText}>{t("scannerHandoff.send")}</Text>
      </Pressable>
      <Text style={styles.hint}>{t("scannerHandoff.sendHint")}</Text>
      {!isGuest && user?.email ? (
        <Text style={styles.account}>{t("scannerHandoff.sendingAccount", { email: user.email })}</Text>
      ) : null}
      {showFreePlanNote && (
        <View style={styles.note}>
          <Feather name="alert-triangle" size={14} color={colors.warningIcon} />
          <Text style={styles.noteText}>{t("scannerHandoff.freePlanLimitNote")}</Text>
        </View>
      )}

      <Modal
        visible={loginSheetVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setLoginSheetVisible(false)}
      >
        <View style={styles.sheetBackdrop}>
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle}>{t("scannerHandoff.loginRequired")}</Text>
            <Pressable style={styles.button} onPress={() => goTo("/(app)/login-method")}>
              <Text style={styles.buttonText}>{t("scannerHandoff.goToLogin")}</Text>
            </Pressable>
            <Pressable style={styles.secondaryButton} onPress={() => goTo("/(app)/email-signup")}>
              <Text style={styles.secondaryButtonText}>{t("scannerHandoff.goToSignUp")}</Text>
            </Pressable>
            <Pressable style={styles.closeButton} onPress={() => setLoginSheetVisible(false)}>
              <Text style={styles.closeButtonText}>{t("common.close")}</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    marginTop: spacing.lg,
    gap: spacing.xs,
  },
  button: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
    backgroundColor: colors.primary,
    borderRadius: radius.lg,
    height: 48,
  },
  buttonPressed: { opacity: 0.85 },
  buttonDisabled: { opacity: 0.5 },
  buttonText: {
    color: colors.white,
    fontSize: fontSize.base,
    fontWeight: "600",
  },
  hint: {
    fontSize: fontSize.sm,
    color: colors.muted,
    textAlign: "center",
  },
  account: {
    fontSize: fontSize.sm,
    color: colors.textSecondary,
    textAlign: "center",
  },
  note: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.sm,
    backgroundColor: colors.warningLight,
    borderWidth: 1,
    borderColor: colors.warningBorder,
    borderRadius: radius.md,
    padding: spacing.md,
    marginTop: spacing.xs,
  },
  noteText: {
    flex: 1,
    fontSize: fontSize.sm,
    color: colors.amber,
  },
  sheetBackdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0,0,0,0.4)",
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.xxl,
    borderTopRightRadius: radius.xxl,
    padding: spacing.xl,
    gap: spacing.md,
  },
  sheetTitle: {
    fontSize: fontSize.xl,
    fontWeight: "700",
    color: colors.text,
    textAlign: "center",
    marginBottom: spacing.sm,
  },
  secondaryButton: {
    alignItems: "center",
    justifyContent: "center",
    height: 48,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    backgroundColor: colors.background,
  },
  secondaryButtonText: {
    color: colors.primary,
    fontSize: fontSize.base,
    fontWeight: "600",
  },
  closeButton: {
    alignItems: "center",
    paddingVertical: spacing.sm,
  },
  closeButtonText: {
    color: colors.muted,
    fontSize: fontSize.md,
  },
});
