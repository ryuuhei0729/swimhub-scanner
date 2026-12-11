/**
 * 結果画面のメニュー情報: 距離・本数・セット数・サークルをタップで編集できる。
 * セット数は「3セット目」ではなく個数 (setCountUnit) で出す。
 */
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

jest.mock("expo-crypto", () => ({ randomUUID: () => "00000000-0000-4000-8000-000000000001" }));
jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key}:${JSON.stringify(opts)}` : key),
  }),
}));

import { MenuInfoCard } from "@/components/scanner/MenuInfoCard";
import { useScanResultStore } from "@/stores/scanResultStore";

const store = () => useScanResultStore.getState();

beforeEach(() => {
  store().reset();
  store().setResult({
    menu: { distance: 50, repCount: 4, setCount: 3, circle: 90, description: "50m×4×3" },
    swimmers: [{ no: 1, name: "A", style: "Fr", times: Array(12).fill(30) as number[] }],
  });
});

async function edit(field: string, value: string) {
  await fireEvent.press(screen.getByTestId(`menu-edit-${field}`));
  await fireEvent.changeText(await screen.findByTestId("menu-edit-input"), value);
}

describe("MenuInfoCard", () => {
  it("セット数は「セット目」(result.set) ではなく個数の文言で出す", async () => {
    await render(<MenuInfoCard />);
    const chip = screen.getByTestId("menu-edit-setCount");
    expect(chip).toHaveTextContent(/result\.setCountUnit:\{"count":3\}/);
    expect(chip).not.toHaveTextContent(/result\.set(?!Count)/);
  });

  it("距離をタップして書き換えられる", async () => {
    await render(<MenuInfoCard />);
    await edit("distance", "100");
    await fireEvent.press(screen.getByTestId("menu-edit-save"));
    expect(store().menu?.distance).toBe(100);
  });

  it("サークルは 分:秒 で入れられ、空欄で null になる", async () => {
    await render(<MenuInfoCard />);
    await edit("circle", "1:45");
    await fireEvent.press(screen.getByTestId("menu-edit-save"));
    expect(store().menu?.circle).toBe(105);

    await edit("circle", "");
    await fireEvent.press(screen.getByTestId("menu-edit-save"));
    expect(store().menu?.circle).toBeNull();
  });

  // 上限は SwimHub が受け取れる範囲 (MENU_LIMITS) と同じ
  it.each([
    ["distance", "4000", 4000],
    ["repCount", "50", 50],
    ["setCount", "20", 20],
    ["circle", "60:00", 3600],
  ] as const)("%s は上限の %s まで保存できる", async (field, value, expected) => {
    await render(<MenuInfoCard />);
    await edit(field, value);
    await fireEvent.press(screen.getByTestId("menu-edit-save"));
    expect(store().menu?.[field]).toBe(expected);
  });

  it.each([
    ["repCount", "0"],
    ["repCount", "51"],
    ["setCount", "abc"],
    ["distance", "12.5"],
    ["distance", "4001"],
    ["setCount", "21"],
    ["circle", "1:75"],
    ["circle", "3601"],
    ["circle", "60:01"],
  ])("%s に %s は保存できない", async (field, value) => {
    await render(<MenuInfoCard />);
    const before = JSON.stringify(store().menu);
    await edit(field, value);
    expect(screen.getByTestId("menu-edit-save")).toBeDisabled();
    await fireEvent.press(screen.getByTestId("menu-edit-save"));
    expect(JSON.stringify(store().menu)).toBe(before);
  });
});
