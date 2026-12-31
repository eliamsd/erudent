import { SiteHeaderView } from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import Skeleton from "@/components/Skeleton";

const cell = "px-2 py-3 first:pl-4 last:pr-4 sm:first:pl-5 sm:last:pr-5";

/** /rankings while the board loads: title, board switch, three podium cards and table rows as blocks. */
export default function Loading() {
  return (
    <div className="flex min-h-screen flex-col bg-bg font-ui text-[17px] leading-[26px] text-text">
      <SiteHeaderView state="player" current="rankings" />

      <main className="mx-auto flex w-full max-w-[1200px] flex-[1_0_auto] flex-col gap-7 px-4 pt-8 pb-16 md:px-10 md:pt-10" aria-busy="true">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1.5">
            <Skeleton className="h-4 w-[110px]" />
            <Skeleton className="h-10 w-[200px]" />
          </div>
          <div className="flex rounded-(--radius-md) border border-line bg-surface p-[3px]">
            <Skeleton className="h-8 w-[66px]" />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} className="overflow-hidden rounded-(--radius-lg) border border-line bg-surface">
              <div className="h-[110px] bg-surface-raised" />
              <div className="relative -mt-[22px] flex flex-col gap-2.5 px-4 pb-4">
                <div className="flex items-center gap-2.5">
                  <div className="size-11 flex-none overflow-hidden rounded-full border-2 border-surface">
                    <Skeleton className="size-full" />
                  </div>
                  <Skeleton className="size-7" />
                </div>
                <Skeleton className="h-6 w-[130px]" />
                <div className="flex items-center justify-between border-t border-line pt-2.5">
                  <Skeleton className="h-7 w-[72px]" />
                  <Skeleton className="h-4 w-[44px]" />
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="overflow-hidden rounded-(--radius-lg) border border-line">
          <div className="flex h-[37px] items-center justify-between border-b border-line px-4 sm:px-5">
            <Skeleton className="h-3 w-[36px]" />
            <Skeleton className="h-3 w-[28px]" />
          </div>
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className={`flex h-[51px] items-center gap-2.5 border-t border-line first:border-t-0 ${cell}`}>
              <Skeleton className="h-4 w-[44px] flex-none sm:w-[56px]" />
              <div className="size-[26px] flex-none overflow-hidden rounded-full">
                <Skeleton className="size-full" />
              </div>
              <Skeleton className="h-4 w-[120px] min-w-0" />
              <Skeleton className="ml-auto h-4 w-[44px] flex-none max-sm:hidden" />
              <Skeleton className="h-4 w-[48px] flex-none sm:ml-10" />
            </div>
          ))}
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
