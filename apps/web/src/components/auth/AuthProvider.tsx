"use client";

import { createContext, useCallback, useEffect, useRef, useMemo, useState, type ReactNode } from "react";
import { useParams, useRouter } from "next/navigation";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { useAuthState } from "@swimhub-scanner/shared/hooks";
import { LOGIN_METHOD_QUERY_PARAM, setLastLoginMethod } from "@/lib/lastLoginMethod";
import { getSafeRedirectPath, REDIRECT_TO_QUERY_PARAM } from "@/lib/redirectTo";
import type { ScannerWebAuthContextValue, SubscriptionInfo } from "@swimhub-scanner/shared/types/auth";

export type AuthContextValue = ScannerWebAuthContextValue;

export const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * OAuth のコールバック URL。ログイン画面の redirect_to (検証済みのものだけ) を載せて、
 * ログイン後に元の画面へ戻れるようにする。無いときは従来の URL のまま
 */
function buildOAuthRedirectTo(method: "google" | "apple"): string {
  const url = new URL(`${window.location.origin}/api/auth/callback`);
  url.searchParams.set(LOGIN_METHOD_QUERY_PARAM, method);
  const redirectTo = getSafeRedirectPath(
    new URLSearchParams(window.location.search).get(REDIRECT_TO_QUERY_PARAM),
  );
  if (redirectTo) url.searchParams.set(REDIRECT_TO_QUERY_PARAM, redirectTo);
  return url.toString();
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const supabase = useMemo(() => getSupabaseBrowserClient() ?? null, []);
  const { user, loading } = useAuthState(supabase);
  const [subscription, setSubscription] = useState<SubscriptionInfo | null>(null);
  const router = useRouter();
  const params = useParams();
  const locale = (params.locale as string) || "ja";

  // 保護者アカウントはこのアプリを使えない。user が決まったら (初期セッション・ログイン・切り替え) 判定し、
  // 保護者ならこの端末のセッションだけ破棄 (local。global だと共有アカウントの他の保護者も締め出す) してログイン画面へ送る。
  // 判定エラーのときは締め出さない (API が 403 / 503 で止める)
  const userId = user?.id ?? null;
  useEffect(() => {
    if (!supabase || !userId) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase.rpc("is_guardian_account");
      if (cancelled) return;
      if (error) {
        console.error("is_guardian_account の判定に失敗しました:", error);
        return;
      }
      if (data !== true) return;
      await supabase.auth.signOut({ scope: "local" });
      router.replace(`/${locale}/login?error=guardian_not_allowed`);
    })().catch((err) => {
      console.error("is_guardian_account の判定に失敗しました:", err);
    });
    return () => {
      cancelled = true;
    };
  }, [supabase, userId, router, locale]);

  // サブスクリプション情報を取得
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

        if (error || !data) {
          return {
            plan: "free",
            status: null,
            cancelAtPeriodEnd: false,
            premiumExpiresAt: null,
            trialEnd: null,
          };
        }

        return {
          plan: data.plan as "free" | "premium",
          status: data.status as SubscriptionInfo["status"],
          cancelAtPeriodEnd: data.cancel_at_period_end ?? false,
          premiumExpiresAt: data.premium_expires_at ?? null,
          trialEnd: data.trial_end ?? null,
        };
      } catch {
        return {
          plan: "free",
          status: null,
          cancelAtPeriodEnd: false,
          premiumExpiresAt: null,
          trialEnd: null,
        };
      }
    },
    [supabase],
  );

  // サブスクリプション情報を再取得（外部から呼び出し可能）
  const refreshSubscription = useCallback(async () => {
    if (!user) return;
    const sub = await fetchSubscription(user.id);
    setSubscription(sub);
  }, [user, fetchSubscription]);

  // ユーザーが変わったらサブスクリプション情報を取得
  const prevUserIdRef = useRef<string | null>(null);
  useEffect(() => {
    const userId = user?.id ?? null;
    if (userId === prevUserIdRef.current) return;
    prevUserIdRef.current = userId;

    if (userId) {
      fetchSubscription(userId).then(setSubscription);
    } else {
      // ユーザーがログアウトした場合はコールバック経由でリセット
      Promise.resolve(null).then(setSubscription);
    }
  }, [user, fetchSubscription]);

  const signInWithGoogle = useCallback(async () => {
    const supabase = getSupabaseBrowserClient()!;
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        // login_method はコールバックがセッション確立時に「直近で利用」を記録するために使う
        redirectTo: buildOAuthRedirectTo("google"),
      },
    });
    if (error) throw error;
  }, []);

  const signInWithApple = useCallback(async () => {
    const supabase = getSupabaseBrowserClient()!;
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "apple",
      options: {
        // login_method はコールバックがセッション確立時に「直近で利用」を記録するために使う
        redirectTo: buildOAuthRedirectTo("apple"),
      },
    });
    if (error) throw error;
  }, []);

  const signInWithEmail = useCallback(async (email: string, password: string) => {
    const supabase = getSupabaseBrowserClient()!;
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    setLastLoginMethod("email");
  }, []);

  const signUpWithEmail = useCallback(async (email: string, password: string, name?: string) => {
    const supabase = getSupabaseBrowserClient()!;
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: name ? { name } : undefined,
        emailRedirectTo: `${window.location.origin}/api/auth/callback`,
      },
    });
    if (error) throw error;
    // 登録済みのメールは Supabase がエラーを返さず、identities が空の user を返す
    if (data?.user && (data.user.identities?.length ?? 0) === 0) {
      throw new Error("User already registered");
    }
  }, []);

  const signOut = useCallback(async () => {
    const supabase = getSupabaseBrowserClient()!;
    // scope: 'local' でサーバーへのリクエストをスキップし、ローカルセッションのみ破棄
    // サーバー不到達時の ERR_CONNECTION_REFUSED を防止
    await supabase.auth.signOut({ scope: "local" });
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isAuthenticated: !!user,
        subscription,
        signInWithGoogle,
        signInWithApple,
        signInWithEmail,
        signUpWithEmail,
        signOut,
        refreshSubscription,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
