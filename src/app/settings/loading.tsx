import { SiteHeaderView } from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import Skeleton from "@/components/Skeleton";

const section = "border-t border-hairline pt-8";

/** /settings while it loads: the heading and the Profile, Appearance and Account sections as blocks. */
export default function Loading() {
  return (
    <div className="flex min-h-screen flex-col bg-bg font-ui text-[17px] leading-[26px] text-text">
      <SiteHeaderView state="player" current="settings" />

      <main className="mx-auto w-full max-w-[960px] flex-[1_0_auto] px-4 pt-8 pb-14 md:px-10" aria-busy="true">
        <Skeleton className="h-[clamp(36px,5vw,56px)] w-[clamp(180px,26vw,260px)]" />

        <div className="mt-10 flex flex-col gap-12">
          <div className={section}>
            <Skeleton className="mb-6 h-[35px] w-[110px]" />
            <div className="flex items-center gap-4">
              <div className="size-16 flex-none overflow-hidden rounded-full">
                <Skeleton className="size-full" />
              </div>
              <div className="flex flex-col gap-2">
                <Skeleton className="h-5 w-[160px]" />
                <Skeleton className="h-4 w-[110px]" />
              </div>
            </div>
            <Skeleton className="mt-6 h-11 w-[170px]" />
          </div>

          <div className={section}>
            <Skeleton className="mb-6 h-[35px] w-[170px]" />
            <div className="flex flex-col gap-3">
              <Skeleton className="h-5 w-[90px]" />
              <div className="flex flex-wrap gap-2">
                <Skeleton className="h-11 w-[96px]" />
                <Skeleton className="h-11 w-[96px]" />
                <Skeleton className="h-11 w-[96px]" />
              </div>
            </div>
          </div>

          <div className={section}>
            <Skeleton className="mb-6 h-[35px] w-[130px]" />
            <div className="flex flex-col gap-6">
              <div className="flex flex-col gap-2">
                <Skeleton className="h-5 w-[90px]" />
                <Skeleton className="h-5 w-[140px]" />
              </div>
              <div className="flex flex-col gap-2">
                <Skeleton className="h-5 w-[60px]" />
                <Skeleton className="h-5 w-[220px]" />
              </div>
            </div>
            <Skeleton className="mt-8 h-11 w-[110px]" />
          </div>
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
