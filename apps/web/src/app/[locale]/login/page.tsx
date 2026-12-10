import { Suspense } from "react";
import { AuthEntry } from "@/components/auth/AuthEntry";

export default function LoginPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-blue-50 py-12 px-4 sm:px-6 lg:px-8">
      <Suspense>
        <AuthEntry />
      </Suspense>
    </main>
  );
}
