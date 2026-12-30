import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { SiteHeaderView } from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import GuestMatch from "@/components/GuestMatch";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Try a duel — Erudent",
};

export default async function TryPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user) redirect("/play");

  return (
    <div className="flex min-h-screen flex-col bg-bg font-ui text-[17px] leading-[26px] text-text">
      <SiteHeaderView state="signed-out" />

      <main className="mx-auto flex w-full max-w-[720px] flex-[1_0_auto] flex-col px-4 pt-8 pb-14 md:px-10 md:pt-14">
        <GuestMatch />
      </main>

      <SiteFooter />
    </div>
  );
}
