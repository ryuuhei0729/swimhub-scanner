// =============================================================================
// 保護者アカウントかどうかの端末内記録 (ユーザー別)
// =============================================================================
//
// 保護者アカウントは scanner を使えない。判定は is_guardian_account RPC で行うが、圏外では
// 問い合わせが失敗するので、最後にサーバーで確認できた値を端末に覚えておく。値があれば
// RPC を待たずに先に使い、RPC の結果で後から更新する。AsyncStorage に置くので、締め出しの
// signOut や clearMmkvCaches (MMKV のみ) では消えない。

import AsyncStorage from "@react-native-async-storage/async-storage";

const KEY_PREFIX = "is-guardian:";

function keyFor(userId: string): string {
  return `${KEY_PREFIX}${userId}`;
}

/** 覚えている値を返す。未保存・読み込み失敗のときは null */
export async function loadCachedIsGuardian(userId: string): Promise<boolean | null> {
  try {
    const value = await AsyncStorage.getItem(keyFor(userId));
    if (value === "1") return true;
    if (value === "0") return false;
    return null;
  } catch {
    return null;
  }
}

/** サーバーで確認できた値を覚える。失敗しても次回問い合わせ直すだけなので無視する */
export async function saveCachedIsGuardian(userId: string, isGuardian: boolean): Promise<void> {
  try {
    await AsyncStorage.setItem(keyFor(userId), isGuardian ? "1" : "0");
  } catch {
    // 無視
  }
}
