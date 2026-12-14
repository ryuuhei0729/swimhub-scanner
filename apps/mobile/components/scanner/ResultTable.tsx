import React, { useState, useRef, type ComponentRef } from "react";
import {
  View,
  Text,
  TextInput,
  ScrollView,
  TouchableOpacity,
  ActionSheetIOS,
  Platform,
  Alert,
  Modal,
  StyleSheet,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { useScanResultStore } from "@/stores/scanResultStore";
import {
  formatTime,
  parseDisplayTime,
  averageTime,
  fastestTime,
  slowestTime,
} from "@swimhub-scanner/shared";
import type { SwimStroke } from "@swimhub-scanner/shared";
import { colors, spacing, radius, fontSize } from "@/theme";

const STROKES: SwimStroke[] = ["Fr", "Br", "Ba", "Fly", "IM"];

const STAT_COLUMNS = [
  { key: "avg", labelKey: "result.average" },
  { key: "fast", labelKey: "result.fastest" },
  { key: "slow", labelKey: "result.slowest" },
] as const;

interface EditingCell {
  swimmerNo: number;
  field: "name" | "time";
  timeIndex?: number;
}

export const ResultTable: React.FC = () => {
  const { t } = useTranslation();
  const STROKE_LABELS: Record<SwimStroke, string> = {
    Fr: t("strokes.Fr"),
    Br: t("strokes.Br"),
    Ba: t("strokes.Ba"),
    Fly: t("strokes.Fly"),
    IM: t("strokes.IM"),
  };
  const {
    menu,
    swimmers,
    updateSwimmerName,
    updateSwimmerStyle,
    updateTime,
    addSwimmer,
    removeSwimmer,
  } = useScanResultStore();

  const [editingCell, setEditingCell] = useState<EditingCell | null>(null);
  const [editValue, setEditValue] = useState("");
  const [stylePickerSwimmerNo, setStylePickerSwimmerNo] = useState<number | null>(null);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);

  if (swimmers.length === 0) return null;

  const maxTimes = Math.max(...swimmers.map((s) => s.times.length));
  // 0 だとセットの区切りを計算できないので 1 以上にする
  const repCount = Math.max(1, menu?.repCount ?? maxTimes);
  const setCount = menu?.setCount ?? 1;
  const showSetHeader = setCount > 1;
  const groupCount = Math.ceil(maxTimes / repCount);
  const stats = swimmers.map((swimmer) => {
    const validTimes = swimmer.times.filter((time): time is number => time !== null);
    return {
      avg: averageTime(validTimes),
      fast: fastestTime(validTimes),
      slow: slowestTime(validTimes),
    };
  });

  const handleStartEdit = (cell: EditingCell, currentValue: string) => {
    setEditingCell(cell);
    setEditValue(currentValue);
  };

  const handleEndEdit = () => {
    if (!editingCell) return;

    if (editingCell.field === "name") {
      updateSwimmerName(editingCell.swimmerNo, editValue);
    } else if (editingCell.field === "time" && editingCell.timeIndex !== undefined) {
      const trimmed = editValue.trim();
      if (trimmed === "") {
        // 空欄への変更は「未読み取り」として明示的にクリアする
        updateTime(editingCell.swimmerNo, editingCell.timeIndex, null);
      } else {
        const parsed = parseDisplayTime(trimmed);
        // 不正な入力（NaN・負数など）は変更を破棄し、既存の値を保持する
        if (parsed !== null) {
          updateTime(editingCell.swimmerNo, editingCell.timeIndex, parsed);
        }
      }
    }

    setEditingCell(null);
    setEditValue("");
  };

  const showStylePicker = (swimmerNo: number, _currentStyle: SwimStroke) => {
    if (Platform.OS === "ios") {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: [t("common.cancel"), ...STROKES.map((s) => STROKE_LABELS[s])],
          cancelButtonIndex: 0,
        },
        (buttonIndex) => {
          if (buttonIndex > 0) {
            updateSwimmerStyle(swimmerNo, STROKES[buttonIndex - 1]!);
          }
        },
      );
    } else {
      // Android の Alert.alert はボタンを先頭3件しか表示しないため
      // 5種目+キャンセルを選択できる専用モーダルを使う
      setStylePickerSwimmerNo(swimmerNo);
    }
  };

  const handleSelectStyle = (style: SwimStroke) => {
    if (stylePickerSwimmerNo !== null) {
      updateSwimmerStyle(stylePickerSwimmerNo, style);
    }
    setStylePickerSwimmerNo(null);
  };

  const handleRemoveSwimmer = (no: number, name: string) => {
    Alert.alert(t("result.deleteSwimmerTitle"), t("result.deleteSwimmerConfirm", { name: name || t("result.noName") }), [
      { text: t("common.cancel"), style: "cancel" },
      { text: t("common.delete"), style: "destructive", onPress: () => removeSwimmer(no) },
    ]);
  };

  const isEditing = (swimmerNo: number, field: string, timeIndex?: number) => {
    if (!editingCell) return false;
    return (
      editingCell.swimmerNo === swimmerNo &&
      editingCell.field === field &&
      editingCell.timeIndex === timeIndex
    );
  };

  return (
    <View style={styles.container}>
      <Text style={styles.title}>{t("result.title")}</Text>

      <View style={styles.tableWrapper}>
        {/* Fixed left columns (名前) */}
        <View style={styles.fixedLeft}>
          {/* Set header spacer (match right side set header row) */}
          {showSetHeader && <View style={styles.fixedHeaderCell} />}
          {/* Header */}
          <View style={styles.fixedHeaderCell}>
            <Text style={styles.headerText}>{t("result.name")}</Text>
          </View>

          {/* Data rows */}
          {swimmers.map((swimmer) => (
            <View key={swimmer.no} style={styles.fixedDataRow}>
              {isEditing(swimmer.no, "name") ? (
                <TextInput
                  style={styles.nameEditInput}
                  value={editValue}
                  onChangeText={setEditValue}
                  onBlur={handleEndEdit}
                  onSubmitEditing={handleEndEdit}
                  autoFocus
                />
              ) : (
                <TouchableOpacity
                  style={styles.nameCell}
                  onPress={() =>
                    handleStartEdit({ swimmerNo: swimmer.no, field: "name" }, swimmer.name)
                  }
                >
                  <Text style={styles.nameCellText} numberOfLines={1}>
                    {swimmer.name || "—"}
                  </Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                style={styles.deleteButton}
                onPress={() => handleRemoveSwimmer(swimmer.no, swimmer.name)}
              >
                <Feather name="x" size={12} color={colors.mutedLight} />
              </TouchableOpacity>
            </View>
          ))}
        </View>

        {/* Scrollable right columns (種目 + タイム + 統計) */}
        <ScrollView
          ref={scrollRef}
          horizontal
          showsHorizontalScrollIndicator={true}
          style={styles.scrollArea}
        >
          <View style={styles.columns}>
            {/* 種目 */}
            <View>
              {showSetHeader && <View style={styles.headerCell} />}
              <View style={[styles.headerCell, styles.styleCell]}>
                <Text style={styles.headerText} numberOfLines={1}>
                  {t("result.style")}
                </Text>
              </View>
              {swimmers.map((swimmer) => (
                <TouchableOpacity
                  key={swimmer.no}
                  style={[styles.dataCell, styles.styleCell]}
                  onPress={() => showStylePicker(swimmer.no, swimmer.style)}
                >
                  <Text style={styles.styleText} numberOfLines={1}>
                    {swimmer.style}
                    <Text style={styles.styleChevron}> ▼</Text>
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            {/* タイム (セットごとにまとめ、列の幅は中身で決まる) */}
            {Array.from({ length: groupCount }, (_, g) => (
              <View key={g} style={g > 0 && styles.setBorder}>
                {showSetHeader && (
                  <View style={[styles.headerCell, styles.timeCell]}>
                    <Text style={styles.setHeaderText} numberOfLines={1}>
                      {g + 1}
                      {t("result.set")}
                    </Text>
                  </View>
                )}
                <View style={styles.columns}>
                  {Array.from({ length: Math.min(repCount, maxTimes - g * repCount) }, (_, r) => {
                    const i = g * repCount + r;
                    return (
                      <View key={i} style={styles.timeCol}>
                        <View style={[styles.headerCell, styles.timeCell]}>
                          <Text style={styles.headerText} numberOfLines={1}>
                            {r + 1}
                            {t("result.repShort")}
                          </Text>
                        </View>
                        {swimmers.map((swimmer, row) => {
                          const time = swimmer.times[i] ?? null;
                          const isNull = time === null;

                          if (isEditing(swimmer.no, "time", i)) {
                            return (
                              <View key={swimmer.no} style={styles.dataCell}>
                                <TextInput
                                  style={styles.timeEditInput}
                                  value={editValue}
                                  onChangeText={setEditValue}
                                  onBlur={handleEndEdit}
                                  onSubmitEditing={handleEndEdit}
                                  keyboardType="decimal-pad"
                                  autoFocus
                                />
                              </View>
                            );
                          }

                          return (
                            <TouchableOpacity
                              key={swimmer.no}
                              style={[styles.dataCell, styles.timeCell, isNull && styles.nullCell]}
                              onPress={() =>
                                handleStartEdit(
                                  { swimmerNo: swimmer.no, field: "time", timeIndex: i },
                                  time !== null ? formatTime(time) : "",
                                )
                              }
                            >
                              <Text
                                style={[
                                  styles.cellText,
                                  !isNull && time === stats[row]?.fast && styles.fastestText,
                                  !isNull && time === stats[row]?.slow && styles.slowestText,
                                  isNull && styles.nullText,
                                ]}
                                numberOfLines={1}
                              >
                                {time !== null ? formatTime(time) : "—"}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    );
                  })}
                </View>
              </View>
            ))}

            {/* 統計 */}
            {STAT_COLUMNS.map(({ key, labelKey }) => (
              <View key={key} style={styles.statCol}>
                {showSetHeader && <View style={styles.headerCell} />}
                <View style={[styles.headerCell, styles.statCell, key === "avg" && styles.avgCol]}>
                  <Text style={styles.headerText} numberOfLines={1}>
                    {t(labelKey)}
                  </Text>
                </View>
                {stats.map((stat, row) => {
                  const value = stat[key];
                  return (
                    <View
                      key={swimmers[row]?.no ?? row}
                      style={[styles.dataCell, styles.statCell, key === "avg" && styles.avgCol]}
                    >
                      <Text
                        style={[
                          styles.cellText,
                          key === "avg" && styles.avgText,
                          key === "fast" && styles.fastestText,
                          key === "slow" && styles.slowestText,
                        ]}
                        numberOfLines={1}
                      >
                        {value !== null ? formatTime(value) : "—"}
                      </Text>
                    </View>
                  );
                })}
              </View>
            ))}
          </View>
        </ScrollView>
      </View>

      {/* Add swimmer */}
      <TouchableOpacity style={styles.addButton} onPress={addSwimmer}>
        <Text style={styles.addButtonText}>{t("result.addSwimmer")}</Text>
      </TouchableOpacity>

      {/* Android 用種目選択モーダル (iOS は ActionSheetIOS を使用) */}
      <Modal
        visible={stylePickerSwimmerNo !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setStylePickerSwimmerNo(null)}
      >
        <TouchableOpacity
          style={styles.pickerOverlay}
          activeOpacity={1}
          onPress={() => setStylePickerSwimmerNo(null)}
        >
          <TouchableOpacity style={styles.pickerCard} activeOpacity={1}>
            <Text style={styles.pickerTitle}>{t("result.selectStyle")}</Text>
            {STROKES.map((s) => (
              <TouchableOpacity
                key={s}
                style={styles.pickerOption}
                onPress={() => handleSelectStyle(s)}
              >
                <Text style={styles.pickerOptionText}>{STROKE_LABELS[s]}</Text>
              </TouchableOpacity>
            ))}
            <TouchableOpacity
              style={styles.pickerCancelButton}
              onPress={() => setStylePickerSwimmerNo(null)}
            >
              <Text style={styles.pickerCancelText}>{t("common.cancel")}</Text>
            </TouchableOpacity>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>
    </View>
  );
};

const ROW_HEIGHT = 40;
const FIXED_WIDTH = 80;
// 隣のタイムとの間はこの2倍あく
const TIME_CELL_PADDING = 4;

const styles = StyleSheet.create({
  container: {
    marginBottom: spacing.lg,
  },
  title: {
    fontSize: fontSize.lg,
    fontWeight: "bold",
    color: colors.textSecondary,
    marginBottom: spacing.sm,
    marginHorizontal: spacing.lg,
  },
  // 表は画面の端から端まで使う (左右の余白・枠線・角丸なし)
  tableWrapper: {
    flexDirection: "row",
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: colors.border,
  },

  // Fixed left
  fixedLeft: {
    width: FIXED_WIDTH,
    backgroundColor: colors.surface,
    borderRightWidth: 1,
    borderRightColor: colors.border,
    zIndex: 1,
  },
  fixedHeaderCell: {
    height: ROW_HEIGHT,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: colors.surfaceRaised,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  fixedDataRow: {
    flexDirection: "row",
    height: ROW_HEIGHT,
    alignItems: "center",
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  nameCell: {
    flex: 1,
    height: ROW_HEIGHT,
    justifyContent: "center",
    paddingHorizontal: spacing.sm,
  },
  nameCellText: {
    fontSize: 13,
    color: colors.textSecondary,
  },
  nameEditInput: {
    flex: 1,
    height: ROW_HEIGHT - 4,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.primary,
    borderRadius: radius.xs,
    fontSize: 13,
    paddingHorizontal: 6,
    marginHorizontal: 2,
  },
  deleteButton: {
    width: 20,
    height: ROW_HEIGHT,
    justifyContent: "center",
    alignItems: "center",
  },

  // Scrollable right
  scrollArea: {
    flex: 1,
  },
  columns: {
    flexDirection: "row",
  },
  headerCell: {
    height: ROW_HEIGHT,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: colors.surfaceRaised,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  dataCell: {
    height: ROW_HEIGHT,
    justifyContent: "center",
    alignItems: "center",
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerText: {
    fontSize: fontSize.sm,
    fontWeight: "600",
    color: colors.muted,
    textAlign: "center",
  },
  cellText: {
    fontSize: 13,
    color: colors.textSecondary,
    textAlign: "center",
  },

  // 列の幅は中身 (いちばん長いセル) で決まる
  styleCell: {
    paddingHorizontal: spacing.sm,
  },
  styleText: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.primary,
  },
  styleChevron: {
    fontSize: 8,
    color: colors.mutedLight,
  },
  timeCol: {
    // 短いタイムや空欄でも押しやすい幅
    minWidth: 40,
    // セット見出しの方が広いときは、その幅を列で分け合う
    flexGrow: 1,
  },
  timeCell: {
    paddingHorizontal: TIME_CELL_PADDING,
  },
  statCol: {
    minWidth: 52,
  },
  statCell: {
    paddingHorizontal: spacing.sm,
  },
  timeEditInput: {
    alignSelf: "stretch",
    // 編集中は列の幅を決めるセルが1つ減るので、"1:05.32" が入る幅を下限にする
    minWidth: 60,
    height: ROW_HEIGHT - 6,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.primary,
    borderRadius: radius.xs,
    fontSize: 13,
    textAlign: "center",
    padding: 0,
    marginHorizontal: 2,
  },

  // Average column highlight
  avgCol: {
    backgroundColor: colors.warningLight,
  },
  avgText: {
    fontWeight: "bold",
    color: colors.amber,
  },

  // Highlights
  nullCell: {
    backgroundColor: colors.warningMuted,
  },
  nullText: {
    color: colors.amber,
  },
  fastestText: {
    color: colors.primary,
    fontWeight: "bold",
  },
  slowestText: {
    color: colors.destructive,
    fontWeight: "bold",
  },

  // Set separators
  setBorder: {
    borderLeftWidth: 2,
    borderLeftColor: colors.mutedLight,
  },
  setHeaderText: {
    fontSize: fontSize.xs,
    fontWeight: "600",
    color: colors.mutedLight,
    textAlign: "center",
  },

  // Add button
  addButton: {
    backgroundColor: colors.surfaceRaised,
    borderRadius: radius.md,
    padding: 10,
    alignItems: "center",
    marginTop: spacing.sm,
    marginHorizontal: spacing.lg,
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderStyle: "dashed",
  },
  addButtonText: {
    color: colors.muted,
    fontSize: fontSize.md,
    fontWeight: "500",
  },

  // Android style picker modal
  pickerOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.4)",
    justifyContent: "flex-end",
  },
  pickerCard: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.xxl,
  },
  pickerTitle: {
    fontSize: fontSize.base,
    fontWeight: "600",
    color: colors.muted,
    textAlign: "center",
    marginBottom: spacing.md,
  },
  pickerOption: {
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  pickerOptionText: {
    fontSize: fontSize.xl,
    color: colors.primary,
    textAlign: "center",
    fontWeight: "600",
  },
  pickerCancelButton: {
    marginTop: spacing.md,
    paddingVertical: 14,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceRaised,
  },
  pickerCancelText: {
    fontSize: fontSize.xl,
    color: colors.textSecondary,
    textAlign: "center",
    fontWeight: "600",
  },
});
