import { SiteHeaderView } from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import Skeleton from "@/components/Skeleton";

const card = "rounded-(--radius-lg) border border-line bg-surface";
// Auto, then the six tier buttons (badge plus name), roughly as wide as the real ones.
const TIER_WIDTHS = ["w-[52px]", "w-[86px]", "w-[108px]", "w-[90px]", "w-[82px]", "w-[70px]", "w-[84px]"];

/** /practice while it loads: the PracticeRoom layout (title, tier switch, problem card, stats aside) as blocks. */
export default function Loading() {
  return (
    <div className="flex min-h-screen flex-col bg-bg font-ui text-[17px] leading-[26px] text-text">
      <SiteHeaderView state="player" />

      <main className="mx-auto w-full max-w-[1240px] flex-[1_0_auto] px-4 pt-8 pb-14 md:px-10" aria-busy="true">
        <div className="flex flex-wrap items-start gap-6">
          <div className="flex min-w-0 flex-[999_1_620px] flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Skeleton className="h-4 w-[240px]" />
              <Skeleton className="h-8 w-[150px]" />
            </div>

            {/* Tier switch. */}
            <div className="flex flex-wrap items-center gap-1 rounded-(--radius-md) border border-line bg-surface p-[3px]">
              {TIER_WIDTHS.map((w, i) => (
                <Skeleton key={i} className={`h-8 ${w}`} />
              ))}
            </div>

            {/* Problem. */}
            <div className={`${card} flex flex-col gap-6 p-6 md:p-8`}>
              <div className="flex items-center justify-between gap-3">
                <Skeleton className="h-4 w-[140px]" />
                <Skeleton className="h-4 w-[80px]" />
              </div>
              <div className="flex flex-col gap-3">
                <Skeleton className="h-6 w-full" />
                <Skeleton className="h-6 w-[85%]" />
                <Skeleton className="h-6 w-[60%]" />
              </div>
              <div className="flex gap-2">
                <Skeleton className="h-12 min-w-0 flex-1" />
                <Skeleton className="h-12 w-[104px]" />
              </div>
            </div>
          </div>

          <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-4">
            {/* Stats. */}
            <div className="grid grid-cols-3 gap-3 rounded-(--radius-lg) border border-line p-5">
              {Array.from({ length: 3 }, (_, i) => (
                <div key={i} className="flex flex-col gap-1">
                  <Skeleton className="h-8 w-[52px]" />
                  <Skeleton className="h-3.5 w-[60px]" />
                </div>
              ))}
            </div>

            {/* By tier. */}
            <div className="flex flex-col rounded-(--radius-lg) border border-line px-5 pt-4 pb-3">
              <Skeleton className="mb-2 h-3.5 w-[70px]" />
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="grid h-[47px] grid-cols-[20px_minmax(0,1fr)_56px] items-center gap-2.5 border-t border-line py-2">
                  <Skeleton className="size-[18px]" />
                  <Skeleton className="h-3.5 w-[90px]" />
                  <Skeleton className="ml-auto h-3.5 w-[36px]" />
                </div>
              ))}
            </div>
          </div>
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
