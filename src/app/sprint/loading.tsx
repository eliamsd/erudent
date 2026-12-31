import { SiteHeaderView } from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import Skeleton from "@/components/Skeleton";

/** /sprint while it loads: the SprintRoom idle screen (title, HUD, problem, input, Start) as blocks at the same heights. */
export default function Loading() {
  return (
    <div className="flex min-h-screen flex-col bg-bg font-ui text-[17px] leading-[26px] text-text">
      <SiteHeaderView state="player" />

      <main className="mx-auto w-full max-w-[1240px] flex-[1_0_auto] px-4 pt-8 pb-14 md:px-10" aria-busy="true">
        <div className="mx-auto flex w-full max-w-[720px] flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Skeleton className="h-4 w-[200px]" />
            <Skeleton className="h-8 w-[120px]" />
          </div>

          <div className="rounded-(--radius-lg) border border-line bg-surface p-5 md:p-8">
            {/* HUD. */}
            <div className="flex h-14 items-start justify-between gap-4">
              <div className="flex flex-col gap-2">
                <Skeleton className="h-4 w-[40px]" />
                <Skeleton className="h-7 w-[72px]" />
              </div>
              <div className="flex flex-col items-end gap-2">
                <Skeleton className="h-4 w-[44px]" />
                <Skeleton className="h-7 w-[32px]" />
              </div>
            </div>

            <div className="mt-4 h-6" />

            <div className="mt-6 flex h-24 items-center justify-center">
              <Skeleton className="h-5 w-[260px] max-w-full" />
            </div>

            <Skeleton className="mx-auto mt-4 h-16 w-full max-w-[18rem]" />

            <div className="mt-6 flex h-[116px] flex-col items-center">
              <Skeleton className="h-11 w-[96px]" />
            </div>
          </div>
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
