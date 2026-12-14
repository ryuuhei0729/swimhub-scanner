import React, { createContext, useContext, useEffect, useState, useCallback, useRef, useMemo } from "react";
import { Alert, AppState } from "react-native";
import type { CustomerInfo } from "react-native-purchases";
import { supabase, clearMmkvCaches } from "@/lib/supabase";
import {
  initRevenueCat,
  loginRevenueCat,
  logoutRevenueCat,
  addCustomerInfoListener,
  PREMIUM_ENTITLEMENT_ID,
} from "@/lib/revenucat";
import type { ScannerMobileAuthContextType, SubscriptionInfo } from "@swimhub-scanner/shared/types/auth";
import { useAuthState } from "@swimhub-scanner/shared/hooks";
import { saveLastLoginMethod } from "@/lib/lastLoginMethod";
import { loadCachedIsGuardian, saveCachedIsGuardian } from "@/lib/guardianCache";
import i18n from "@/lib/i18n";

/** サブスクリプション情報付きの認証コンテキスト型 */
export type AuthContextType = ScannerMobileAuthContextType & {
  subscription: SubscriptionInfo | null;
  refreshSubscription: () => Promise<void>;
  /**
   * RevenueCat の CustomerInfo を一次ソースとしてローカルの subscription を即時反映する。
   * Supabase (Webhook 反映先) が追いつくまでの数秒間、購入直後に広告や上限バナーが
   * 誤表示されるのを防ぐ。反映後に Supabase 側の正データで追認（リトライ）する。
   */
  applyCustomerInfo: (info: CustomerInfo) => void;
  /** 認証状態の遷移中（ログイン/ログアウト直後）に true になる */
  transitioning: boolean;
  /**
   * パスワードリセット (recovery) の deep link 処理中に true になる。
   * exchangeCodeForSession の SIGNED_IN 通知は種別 (recovery か通常サインインか) が
   * 判明する前に飛ぶため、AuthGate の「ログイン済みなら (app) へ」自動遷移を
   * 一時的に抑止するために使う。判明した時点で呼び出し側が false に戻す。
   */
  pendingRecoveryCheck: boolean;
  setPendingRecoveryCheck: (pending: boolean) => void;
  /**
   * ログイン済みで、保護者かどうかの判定中、または保護者を締め出している最中に true。
   * この間はアプリ本体 ((app)) を見せず、AuthGate は遷移を決めない。`loading` には含めない
   * ((auth) の画面、特にパスワード再設定画面を、判定の間もアンマウントしないため)。
   */
  guardianCheckPending: boolean;
};

/**
 * 保護者アカウント (F7) の判定結果。判定が終わるまでは該当ユーザーの分が無い (= 判定中)。
 * - guardian: 保護者。アプリ自身の signOut で締め出す
 * - normal: 保護者でないと確定 (RevenueCat にログインしてよい)
 * - provisional: 通信できず保存も無いので仮に通している。フォアグラウンドに戻ったら判定し直す
 */
type GuardianResult = { userId: string; status: "guardian" | "normal" | "provisional" };

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, session, loading } = useAuthState(supabase);
  const [subscription, setSubscription] = useState<SubscriptionInfo | null>(null);
  const [transitioning, setTransitioning] = useState(false);
  const [pendingRecoveryCheck, setPendingRecoveryCheck] = useState(false);
  const prevUserRef = useRef<typeof user>(undefined);
  const [guardian, setGuardian] = useState<GuardianResult | null>(null);
  const userId = user?.id ?? null;
  const guardianStatus = guardian && guardian.userId === userId ? guardian.status : null;
  const userIdRef = useRef<string | null>(null);
  const guardianRef = useRef<GuardianResult | null>(null);
  // 締め出しの signOut を始めたユーザー (同じユーザーで Alert を重ねない)
  const lockedOutUserIdRef = useRef<string | null>(null);

  // 認証状態の遷移を検知してローディング画面を表示する
  // （初回ロード完了後、user の有無が変わった場合にのみ発火）
  useEffect(() => {
    if (loading) return;

    const prevUser = prevUserRef.current;
    if (prevUser === undefined) {
      // 初回ロード完了時は遷移とみなさない
      prevUserRef.current = user;
      return;
    }

    const wasLoggedIn = !!prevUser;
    const isLoggedIn = !!user;

    if (wasLoggedIn !== isLoggedIn) {
      setTransitioning(true);
    }

    prevUserRef.current = user;
  }, [user, loading]);

  // transitioning を一定時間後に自動リセット
  useEffect(() => {
    if (!transitioning) return;
    const timer = setTimeout(() => setTransitioning(false), 400);
    return () => clearTimeout(timer);
  }, [transitioning]);

  // RevenueCat SDK の初期化
  useEffect(() => {
    initRevenueCat();
  }, []);

  // Supabase の user_subscriptions テーブルからサブスクリプション情報を直接取得する
  // API 経由だと Bearer token の有効期限切れで 401 になる問題があったため、
  // Supabase クライアントを直接使う（token refresh が内蔵されている）
  const fetchSubscription = useCallback(
    async (userId: string): Promise<SubscriptionInfo | null> => {
      if (!supabase) return null;
      try {
        const { data, error } = (await supabase
          .from("user_subscriptions")
          .select("plan, status, cancel_at_period_end, premium_expires_at, trial_end")
          .eq("id", userId)
          .single()) as {
          data: {
            plan: string;
            status: string | null;
            cancel_at_period_end: boolean | null;
            premium_expires_at: string | null;
            trial_end: string | null;
          } | null;
          error: unknown;
        };
        if (error || !data) return null;
        return {
          plan: data.plan as "free" | "premium",
          status: data.status as SubscriptionInfo["status"],
          cancelAtPeriodEnd: data.cancel_at_period_end ?? false,
          premiumExpiresAt: data.premium_expires_at ?? null,
          trialEnd: data.trial_end ?? null,
        };
      } catch {
        return null;
      }
    },
    [],
  );

  // サブスクリプション情報を再取得する
  const refreshSubscription = useCallback(async () => {
    if (!user?.id) {
      setSubscription(null);
      return;
    }
    const sub = await fetchSubscription(user.id);
    if (sub !== null) setSubscription(sub);
  }, [user, fetchSubscription]);

  // Supabase (Webhook 反映先) の正データを数回リトライで追認する
  // 楽観適用 (applyCustomerInfo) の後始末としてのみ呼ばれるため、premium を確認できた
  // 場合のみ採用する。Supabase 側の Webhook 反映が遅れて plan=free を返しているだけの
  // 可能性があり、ここで無条件に free を採用すると購入直後の楽観 premium を
  // 巻き戻してしまう (R2)。全リトライで premium を確認できなかった場合も、
  // RC entitlement が実在した場合のみ楽観 premium にしているため、その状態を
  // そのまま維持してよい（巻き戻さない）。
  const reconcileSubscriptionWithRetry = useCallback(
    async (userId: string) => {
      const delaysMs = [1500, 3000, 6000];
      for (const delayMs of delaysMs) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        const sub = await fetchSubscription(userId);
        if (sub?.plan === "premium") {
          setSubscription(sub);
          return;
        }
      }
    },
    [fetchSubscription],
  );

  // RevenueCat の CustomerInfo を一次ソースにローカル subscription を即時反映する
  // 楽観適用は premium への昇格方向のみ行う (R4)。web の Stripe 課金者は RC entitlement
  // を持たないため、entitlement が無いことをもって free に降格すると、起動/フォアグラウンド
  // 復帰時に customerInfo リスナー経由で誤って premium→free に落ちてしまう。
  // 降格は必ず Supabase (server 権威) の追認 (reconcileSubscriptionWithRetry) に委ねる。
  const applyCustomerInfo = useCallback(
    (info: CustomerInfo) => {
      const entitlement = info.entitlements.active[PREMIUM_ENTITLEMENT_ID];
      if (entitlement) {
        setSubscription((prev) => ({
          plan: "premium",
          status: entitlement.periodType === "TRIAL" ? "trialing" : "active",
          cancelAtPeriodEnd: !entitlement.willRenew,
          premiumExpiresAt: entitlement.expirationDate,
          trialEnd:
            entitlement.periodType === "TRIAL"
              ? entitlement.expirationDate
              : (prev?.trialEnd ?? null),
        }));
      }
      // entitlement が無い場合はここでは free に降格しない。降格が正当かどうかの判断は
      // reconcileSubscriptionWithRetry 経由の Supabase 追認に委ねる。

      if (user?.id) {
        void reconcileSubscriptionWithRetry(user.id);
      }
    },
    [user, reconcileSubscriptionWithRetry],
  );

  // 保護者アカウントかどうかを判定する。RPC が成功すれば結果を保存して確定する。
  // 通信で失敗したときは、保存があればそれ、無ければ仮に通す (provisional)。
  const resolveIsGuardian = useCallback(async (id: string, isCurrent: () => boolean) => {
    if (!supabase) return;
    const cached = await loadCachedIsGuardian(id);
    if (!isCurrent()) return;
    // 保存があれば、RPC を待たずにそれで進める (保護者でない: 本体へ入れる、保護者: 締め出す)。
    // RPC の結果は裏で反映する。保存が無いときだけ、RPC が返るまで待つ
    if (cached !== null) {
      setGuardian({ userId: id, status: cached ? "guardian" : "normal" });
    }
    try {
      const { data, error } = await supabase.rpc("is_guardian_account");
      if (!isCurrent()) return;
      if (!error) {
        const isGuardian = data === true;
        void saveCachedIsGuardian(id, isGuardian);
        setGuardian({ userId: id, status: isGuardian ? "guardian" : "normal" });
        return;
      }
    } catch {
      if (!isCurrent()) return;
    }
    setGuardian({
      userId: id,
      status: cached === null ? "provisional" : cached ? "guardian" : "normal",
    });
  }, []);

  useEffect(() => {
    userIdRef.current = userId;
  }, [userId]);
  useEffect(() => {
    guardianRef.current = guardian;
  }, [guardian]);

  // ユーザーが変わったら保護者かどうかとサブスクリプション情報を取り直す
  useEffect(() => {
    if (!userId) {
      lockedOutUserIdRef.current = null;
      setGuardian(null);
      setSubscription(null);
      return undefined;
    }
    let isCurrent = true;
    void resolveIsGuardian(userId, () => isCurrent);
    return () => {
      isCurrent = false;
    };
  }, [userId, resolveIsGuardian]);

  // 保護者でないと確定するまで RevenueCat にログインしない (保護者アカウントは複数人で共有される)
  useEffect(() => {
    if (userId && guardianStatus === "normal") {
      loginRevenueCat(userId);
    }
  }, [userId, guardianStatus]);

  useEffect(() => {
    if (!userId || (guardianStatus !== "normal" && guardianStatus !== "provisional")) return;
    fetchSubscription(userId).then((sub) => {
      if (sub !== null) setSubscription(sub);
    });
  }, [userId, guardianStatus, fetchSubscription]);

  // 通信できずに確定できなかった判定 (provisional) と、締め出しの signOut が失敗した保護者は、
  // フォアグラウンドに戻ったときに判定し直す
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      if (next !== "active") return;
      const id = userIdRef.current;
      const current = guardianRef.current;
      if (!id || !current || current.userId !== id) return;
      const needsRetry =
        current.status === "provisional" ||
        (current.status === "guardian" && lockedOutUserIdRef.current === null);
      if (needsRetry) void resolveIsGuardian(id, () => userIdRef.current === id);
    });
    return () => subscription.remove();
  }, [resolveIsGuardian]);

  // RevenueCat の顧客情報変更リスナー: 購入/更新/リストア時に一次ソースとして即時反映
  useEffect(() => {
    if (!user) return;

    const removeListener = addCustomerInfoListener((info) => {
      applyCustomerInfo(info);
    });

    return removeListener;
  }, [user, applyCustomerInfo]);

  const signIn = useCallback(async (email: string, password: string) => {
    if (!supabase) {
      return { error: new Error("Supabaseクライアントが初期化されていません") };
    }
    try {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) {
        return { error };
      }
      await saveLastLoginMethod("email");
      return { error: null };
    } catch (error) {
      return { error: error as Error };
    }
  }, []);

  const signUp = useCallback(async (email: string, password: string, name: string) => {
    if (!supabase) {
      return { error: new Error("Supabaseクライアントが初期化されていません") };
    }
    try {
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: { name },
          // 確認メールのリンク先をブラウザ(LP)ではなくアプリに戻す。
          // パス無しの bare スキームのため、_layout.tsx のグローバル deep link
          // ハンドラでは hostname/path が null になり、`auth/callback` (Google OAuth) や
          // `reset-password` (パスワードリセット) のパスマーカーとは衝突しない。
          emailRedirectTo: "swimhub-scanner://",
        },
      });
      if (error) {
        return { error };
      }
      // Supabase は Confirm Email 有効時、登録済みメールでも error を返さず
      // identities が空配列の user を返す（メール列挙対策のデフォルト挙動）。
      // 確認メールも実際には送信されないため、明示的にエラーへ変換する。
      if (data?.user && (data.user.identities?.length ?? 0) === 0) {
        return { error: new Error("User already registered") };
      }
      return { error: null };
    } catch (error) {
      return { error: error as Error };
    }
  }, []);

  const signOut = useCallback(async () => {
    if (!supabase) {
      return { error: new Error("Supabaseクライアントが初期化されていません") };
    }
    try {
      setTransitioning(true);

      await logoutRevenueCat();

      const { error } = await supabase.auth.signOut({ scope: "local" });
      if (error) {
        // 通信できないと local でもセッションは消えない。再試行も失敗したら、成功として返さない
        const { error: retryError } = await supabase.auth.signOut({ scope: "local" });
        if (retryError) return { error: retryError };
      }
    } catch {
      try {
        await supabase.auth.signOut({ scope: "local" });
      } catch (localError) {
        console.error("Sign out error:", localError);
        return { error: localError as Error };
      }
    } finally {
      setSubscription(null);
      clearMmkvCaches();

      try {
        const { useScanResultStore } = await import("@/stores/scanResultStore");
        useScanResultStore.getState().reset();
      } catch {
        // ストアがまだ読み込まれていない場合は無視
      }
    }
    return { error: null };
  }, []);

  // 保護者アカウントはアプリ自身の signOut (local) で締め出し、理由を Alert で出す。
  // 入口 (get-started) への遷移は user が null になったときの AuthGate が行う
  useEffect(() => {
    if (!userId || guardian?.userId !== userId || guardian.status !== "guardian") return;
    if (lockedOutUserIdRef.current === userId) return;
    lockedOutUserIdRef.current = userId;
    void (async () => {
      const { error } = await signOut();
      if (error) lockedOutUserIdRef.current = null;
      Alert.alert(i18n.t("auth.guardianNotAllowed.title"), i18n.t("auth.guardianNotAllowed.description"));
    })();
  }, [userId, guardian, signOut]);

  // 保護者かどうかの判定が終わるまで、また保護者を締め出すまでは、アプリ本体に入れない
  const guardianCheckPending = !!user && (guardianStatus === null || guardianStatus === "guardian");

  const value: AuthContextType = useMemo(() => ({
    user,
    session,
    loading,
    guardianCheckPending,
    isAuthenticated: !!user,
    subscription,
    transitioning,
    pendingRecoveryCheck,
    setPendingRecoveryCheck,
    signIn,
    signUp,
    signOut,
    refreshSubscription,
    applyCustomerInfo,
  }), [user, session, loading, guardianCheckPending, subscription, transitioning, pendingRecoveryCheck, signIn, signUp, signOut, refreshSubscription, applyCustomerInfo]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
};
