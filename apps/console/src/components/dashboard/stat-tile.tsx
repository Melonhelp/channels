import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Card } from "@/components/ui/card";

type Tone = "melon" | "blue" | "green" | "orange";

const toneMap: Record<Tone, string> = {
  melon: "bg-melon-soft text-melon-active",
  blue: "bg-info/10 text-info",
  green: "bg-success/10 text-success",
  orange: "bg-warning/12 text-warning",
};

export function StatTile({
  icon: Icon,
  value,
  label,
  tone = "melon",
}: {
  icon: LucideIcon;
  value: string | number;
  label: string;
  tone?: Tone;
}) {
  return (
    <Card className="flex flex-row items-center gap-3.5 p-4">
      <div
        className={cn(
          "grid size-11 shrink-0 place-items-center rounded-xl",
          toneMap[tone],
        )}
      >
        <Icon className="size-5" />
      </div>
      <div className="min-w-0">
        <div className="font-display text-[22px] font-semibold leading-tight text-fg-2">
          {value}
        </div>
        <div className="truncate text-xs text-muted-foreground">{label}</div>
      </div>
    </Card>
  );
}
