/**
 * メールアドレスの形式チェック（メール画面 (app/(auth)/email) のログイン・新規登録共通）
 */
export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(email: string): boolean {
  return EMAIL_REGEX.test(email);
}
