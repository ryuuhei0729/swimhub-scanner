import React, { useState } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  Modal,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { formatCircleTime, parseCircleInput, MENU_LIMITS } from "@swimhub-scanner/shared";
import { useScanResultStore } from "@/stores/scanResultStore";
import { colors, spacing, radius, fontSize } from "@/theme";

type MenuField = "distance" | "repCount" | "setCount" | "circle";

/** サークルの編集欄に出す初期値。1分以上は 分:秒 にする */
const circleToInput = (seconds: number | null): string => {
  if (seconds === null) return "";
  if (seconds < 60) return String(seconds);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/** 入力を値にする。読めない・範囲外は undefined (保存できない) */
const parseField = (field: MenuField, input: string): number | null | undefined => {
  const trimmed = input.trim();
  const { min, max } = MENU_LIMITS[field];
  if (field === "circle") {
    if (trimmed === "") return null;
    const seconds = parseCircleInput(trimmed);
    return seconds !== null && seconds >= min && seconds <= max ? seconds : undefined;
  }
  if (!/^\d+$/.test(trimmed)) return undefined;
  const value = Number(trimmed);
  return value >= min && value <= max ? value : undefined;
};

/** 結果画面の上部に出すメニュー情報。距離・本数・セット数・サークルはタップで直せる */
export const MenuInfoCard: React.FC = () => {
  const { t } = useTranslation();
  const { menu, updateMenu } = useScanResultStore();
  const [editingField, setEditingField] = useState<MenuField | null>(null);
  const [editValue, setEditValue] = useState("");

  if (!menu) return null;

  const fields: Array<{ field: MenuField; label: string; value: string }> = [
    { field: "distance", label: t("result.distance"), value: `${menu.distance}m` },
    {
      field: "repCount",
      label: t("result.repCount"),
      value: `${menu.repCount}${t("result.repShort")}`,
    },
    {
      field: "setCount",
      label: t("result.setCount"),
      value: t("result.setCountUnit", { count: menu.setCount }),
    },
    {
      field: "circle",
      label: t("result.circle"),
      value: menu.circle ? formatCircleTime(menu.circle) : "—",
    },
  ];

  const openEditor = (field: MenuField) => {
    setEditValue(field === "circle" ? circleToInput(menu.circle) : String(menu[field]));
    setEditingField(field);
  };

  const closeEditor = () => setEditingField(null);

  const parsed = editingField ? parseField(editingField, editValue) : undefined;
  const canSave = parsed !== undefined;

  const handleSave = () => {
    if (!editingField || parsed === undefined) return;
    if (editingField === "circle") {
      updateMenu({ circle: parsed });
    } else if (parsed !== null) {
      updateMenu({ [editingField]: parsed });
    }
    closeEditor();
  };

  const editingLabel = fields.find((f) => f.field === editingField)?.label ?? "";

  return (
    <View style={styles.card}>
      <Text style={styles.title}>{t("scanner.menuInfo")}</Text>
      {menu.description !== "" && <Text style={styles.description}>{menu.description}</Text>}
      <View style={styles.details}>
        {fields.map(({ field, label, value }) => (
          <TouchableOpacity
            key={field}
            style={styles.detail}
            onPress={() => openEditor(field)}
            accessibilityRole="button"
            accessibilityLabel={t("result.editMenuTitle", { label })}
            testID={`menu-edit-${field}`}
          >
            <Text style={styles.detailText}>
              {label}: {value}
            </Text>
            <Feather name="edit-2" size={10} color={colors.mutedLight} />
          </TouchableOpacity>
        ))}
      </View>

      <Modal
        visible={editingField !== null}
        transparent
        animationType="fade"
        onRequestClose={closeEditor}
      >
        <KeyboardAvoidingView
          style={styles.overlay}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={closeEditor} />
          <View style={styles.dialog}>
            <Text style={styles.dialogTitle}>{t("result.editMenuTitle", { label: editingLabel })}</Text>
            <TextInput
              style={styles.input}
              value={editValue}
              onChangeText={setEditValue}
              onSubmitEditing={handleSave}
              keyboardType={
                editingField === "circle"
                  ? Platform.OS === "ios"
                    ? "numbers-and-punctuation"
                    : "default"
                  : "number-pad"
              }
              returnKeyType="done"
              autoFocus
              selectTextOnFocus
              testID="menu-edit-input"
            />
            <Text style={[styles.hint, !canSave && styles.hintError]}>
              {editingField === "circle"
                ? t("result.circleInputHint")
                : editingField
                  ? t("result.menuInputRange", MENU_LIMITS[editingField])
                  : ""}
            </Text>
            <View style={styles.actions}>
              <TouchableOpacity style={styles.cancelButton} onPress={closeEditor}>
                <Text style={styles.cancelText}>{t("common.cancel")}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.saveButton, !canSave && styles.saveButtonDisabled]}
                onPress={handleSave}
                disabled={!canSave}
                testID="menu-edit-save"
              >
                <Text style={styles.saveText}>{t("common.save")}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.background,
    borderRadius: radius.lg,
    padding: spacing.lg,
    marginBottom: spacing.lg,
  },
  title: {
    fontSize: fontSize.lg,
    fontWeight: "bold",
    color: colors.primaryDarkest,
    marginBottom: spacing.xs,
  },
  description: {
    fontSize: fontSize.md,
    color: colors.textSecondary,
    marginBottom: spacing.sm,
  },
  details: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  detail: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    backgroundColor: colors.primaryLight,
    borderRadius: radius.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  detailText: {
    fontSize: 13,
    color: colors.muted,
  },

  overlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.4)",
    justifyContent: "center",
    padding: spacing.xl,
  },
  dialog: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    padding: spacing.lg,
  },
  dialogTitle: {
    fontSize: fontSize.lg,
    fontWeight: "600",
    color: colors.textSecondary,
    marginBottom: spacing.md,
  },
  input: {
    borderWidth: 1,
    borderColor: colors.primary,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    fontSize: fontSize.xl,
    color: colors.text,
    backgroundColor: colors.surface,
  },
  hint: {
    marginTop: spacing.sm,
    fontSize: fontSize.sm,
    color: colors.muted,
  },
  hintError: {
    color: colors.destructive,
  },
  actions: {
    flexDirection: "row",
    gap: spacing.sm,
    marginTop: spacing.lg,
  },
  cancelButton: {
    flex: 1,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceRaised,
    alignItems: "center",
  },
  cancelText: {
    fontSize: fontSize.md,
    fontWeight: "600",
    color: colors.textSecondary,
  },
  saveButton: {
    flex: 1,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.primary,
    alignItems: "center",
  },
  saveButtonDisabled: {
    opacity: 0.4,
  },
  saveText: {
    fontSize: fontSize.md,
    fontWeight: "600",
    color: colors.white,
  },
});
