/**
 * One flat placeholder block for loading.tsx screens. Size and shape come from className.
 * The slow fade only runs under motion-safe, so reduced-motion users see a still block.
 */
export default function Skeleton({ className = "" }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`rounded-(--radius-sm) bg-surface-raised motion-safe:animate-[pulse_2.4s_ease-in-out_infinite] ${className}`}
    />
  );
}
