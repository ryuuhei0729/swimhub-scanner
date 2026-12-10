import { Suspense } from "react";
import type { Metadata } from "next";
import { ResetPasswordForm } from "@/components/auth/ResetPasswordForm";

// 検索結果の入口は /login。手順の途中のページは出さない
export const metadata: Metadata = {
  robots: { index: false, follow: true },
};

export default function ResetPasswordPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-blue-50 py-12 px-4 sm:px-6 lg:px-8">
      <Suspense>
        <ResetPasswordForm />
      </Suspense>
    </main>
  );
}
