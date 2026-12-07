// =============================================================================
// ログイン後の戻り先 (redirect_to) の検証
// =============================================================================
//
// 同一オリジンの相対パスだけを通す。共有パッケージ (@ryuuhei0729/swimhub-oauth/web) は
// next/headers を import していてクライアントから使えないため、クライアント用の小さな検証をここに持つ。
// サーバー側 (/api/auth/callback) は redirect_to を別途検証して使う。

export const REDIRECT_TO_QUERY_PARAM = "redirect_to";

const DUMMY_ORIGIN = "http://redirect-check.invalid";
// 制御文字 (改行・NUL など) とバックスラッシュ
const FORBIDDEN_CHARS = /[\u0000-\u001f\u007f\\]/;

function isSafeRelativePath(path: string): boolean {
  if (!path.startsWith("/") || path.startsWith("//")) return false;
  if (FORBIDDEN_CHARS.test(path)) return false;
  if (path.split(/[/?#]/).some((segment) => segment === "..")) return false;
  try {
    return new URL(path, DUMMY_ORIGIN).origin === DUMMY_ORIGIN;
  } catch {
    return false;
  }
}

/** 安全な相対パスならそのまま返し、そうでなければ null */
export function getSafeRedirectPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (!isSafeRelativePath(raw)) return null;
  // /%2F%2Fevil.com のようなエンコードでの回避は、デコードした形でも同じ検査を通す
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  return isSafeRelativePath(decoded) ? raw : null;
}
