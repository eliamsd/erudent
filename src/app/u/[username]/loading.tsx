import { SiteHeaderView } from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import Skeleton from "@/components/Skeleton";

const card = "min-w-0 rounded-(--radius-lg) border border-line bg-surface";

/** /u/[username] while the profile loads: banner, header, stat strip, Elo chart, recent duels and mastery as blocks. */
export default function Loading() {
  return (
    <div className="flex min-h-screen flex-col bg-bg font-ui text-[17px] leading-[26px] text-text">
      <SiteHeaderView state="player" />

      <main className="flex-[1_0_auto]" aria-busy="true">
        <div className="h-[260px] bg-surface md:h-[320px]" />

        <div className="relative mx-auto -mt-[140px] flex max-w-[1200px] flex-col gap-7 px-4 pb-16 md:-mt-[150px] md:px-10">
          {/* ProfileHeader. */}
          <div className="flex flex-wrap items-end justify-between gap-5">
            <div className="flex min-w-0 items-end gap-4 md:gap-[22px]">
              <div className="size-[88px] flex-none overflow-hidden rounded-full md:size-28">
                <Skeleton className="size-full" />
              </div>
              <div className="flex min-w-0 flex-col gap-2 pb-1.5">
                <Skeleton className="h-7 w-[150px] md:h-9 md:w-[220px]" />
                <Skeleton className="h-4 w-[120px]" />
              </div>
            </div>
          </div>

          {/* Stat strip. */}
          <div className="flex flex-wrap overflow-hidden rounded-(--radius-lg) border border-line">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="-mt-px -ml-px flex min-w-[140px] flex-1 flex-col gap-1 border-t border-l border-line px-5 py-[18px]">
                <Skeleton className="h-7 w-[72px]" />
                <Skeleton className="h-3.5 w-[56px]" />
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-start gap-4">
            <div className="flex min-w-0 flex-[2_1_560px] flex-col gap-4">
              {/* EloChart. */}
              <div className="flex flex-col gap-4 rounded-(--radius-lg) border border-line p-5">
                <Skeleton className="h-3.5 w-[90px]" />
                <Skeleton className="h-[180px] w-full" />
              </div>
              {/* RecentDuels. */}
              <div className="flex flex-col gap-3 rounded-(--radius-lg) border border-line p-5">
                <Skeleton className="h-3.5 w-[110px]" />
                {Array.from({ length: 5 }, (_, i) => (
                  <Skeleton key={i} className="h-10 w-full" />
                ))}
              </div>
            </div>

            <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-4">
              <div className={`${card} flex flex-col gap-3.5 p-(--space-6)`}>
                <Skeleton className="h-3.5 w-[70px]" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-[80%]" />
                <Skeleton className="h-4 w-[120px]" />
              </div>
            </div>
          </div>
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
