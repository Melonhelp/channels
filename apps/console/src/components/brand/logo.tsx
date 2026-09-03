import Image from "next/image";
import { cn } from "@/lib/utils";

/**
 * Wordmark de Melonhelp Channels: la mascota Melonbot + "Melonhelp Channels".
 * Se usa sobre el sidebar oscuro (rind) y en las pantallas de auth.
 */
export function Logo({
  className,
  onDark = true,
}: {
  className?: string;
  onDark?: boolean;
}) {
  return (
    <div className={cn("flex items-center gap-2.5", className)}>
      <Image
        src="/brand/melonbot.png"
        alt="Melonbot"
        width={30}
        height={30}
        className="h-[30px] w-[30px] object-contain"
        priority
      />
      <span
        className={cn(
          "font-display text-[15px] font-semibold leading-none",
          onDark ? "text-white" : "text-ink",
        )}
      >
        Melonhelp <em className="font-medium not-italic text-melon">Channels</em>
      </span>
    </div>
  );
}
