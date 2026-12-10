import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { cx } from "@/utils/cx"

export function PendingGlyph({ className }: { className?: string }) {
  return <SpinnerGlyph className={cx("text-current", className)} size="sm" />
}
