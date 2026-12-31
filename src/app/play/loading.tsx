import { SiteHeaderView } from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import Skeleton from "@/components/Skeleton";

const card = "min-w-0 rounded-(--radius-lg) border border-line bg-surface";

/** /play while the lobby loads: the page shell with blocks where the banner, lobby, rating, sprint and mastery sit. */
export default function Loading() {
  return (
    <div className="flex min-h-screen flex-col bg-bg font-ui text-[17px] leading-[26px] text-text">
      <SiteHeaderView state="player" current="play" />

      <main className="flex-[1_0_auto]" aria-busy="true">
        {/* LobbyBanner: 260px, 300px from md. */}
        <div className="relative h-[260px] bg-surface md:h-[300px]">
          <div className="absolute inset-x-0 bottom-6 mx-auto flex max-w-[1280px] items-end justify-between gap-4 px-4 md:px-10">
            <div className="flex items-end gap-4">
              <div className="size-[72px] flex-none overflow-hidden rounded-full md:size-[88px]">
                <Skeleton className="size-full" />
              </div>
              <div className="flex flex-col gap-2 pb-1.5">
                <Skeleton className="h-7 w-[160px] md:w-[220px]" />
                <Skeleton className="h-4 w-[110px]" />
              </div>
            </div>
            <Skeleton className="h-10 w-[120px] max-sm:hidden" />
          </div>
        </div>

        <div className="mx-auto flex max-w-[1280px] flex-col gap-4 px-4 pt-2 pb-16 md:px-10 md:pb-24">
          {/* Arena tabs. */}
          <div className="flex h-[47px] items-center gap-6 border-b border-line px-3.5">
            <Skeleton className="h-4 w-[96px]" />
            <Skeleton className="h-4 w-[64px]" />
            <Skeleton className="h-4 w-[84px]" />
          </div>

          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap gap-4">
              {/* Lobby. */}
              <div className={`${card} flex flex-[2_1_520px] flex-col gap-[18px] px-5 py-5 md:px-6 md:py-[22px]`}>
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex flex-col gap-2">
                    <Skeleton className="h-[26px] w-[140px]" />
                    <Skeleton className="h-4 w-[220px]" />
                  </div>
                  <Skeleton className="h-10 w-[190px]" />
                </div>
                <div className="flex flex-wrap items-center gap-4">
                  <Skeleton className="h-11 w-[150px]" />
                  <Skeleton className="h-11 w-[120px]" />
                </div>
              </div>

              {/* RatingCard. */}
              <div className={`${card} flex flex-[1_1_300px] flex-col gap-2.5 px-5 py-[18px]`}>
                <Skeleton className="h-4 w-[96px]" />
                <Skeleton className="h-14 w-full" />
              </div>
            </div>

            {/* SprintLobby. */}
            <div className={`${card} flex flex-col gap-[18px] px-5 py-5 md:px-6 md:py-[22px]`}>
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-col gap-2">
                  <Skeleton className="h-[26px] w-[110px]" />
                  <Skeleton className="h-4 w-[200px]" />
                </div>
                <Skeleton className="h-10 w-[170px]" />
              </div>
              <div className="flex flex-col gap-2">
                <Skeleton className="h-4 w-[90px]" />
                <div className="flex flex-wrap gap-2">
                  <Skeleton className="h-11 w-[96px]" />
                  <Skeleton className="h-11 w-[112px]" />
                  <Skeleton className="h-11 w-[104px]" />
                </div>
              </div>
              <Skeleton className="h-11 w-[96px]" />
            </div>

            {/* MasteryMap. */}
            <div className="mt-(--space-6)">
              <Skeleton className="h-4 w-[80px]" />
              <div className="mt-(--space-4) grid grid-cols-1 gap-x-(--space-8) gap-y-(--space-4) md:grid-cols-2">
                {Array.from({ length: 6 }, (_, i) => (
                  <div key={i} className="flex min-h-11 flex-col justify-center gap-(--space-2) py-(--space-2)">
                    <div className="flex items-center justify-between gap-(--space-4)">
                      <Skeleton className="h-4 w-[120px]" />
                      <Skeleton className="h-4 w-[28px]" />
                    </div>
                    <Skeleton className="h-0.5 w-full" />
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
