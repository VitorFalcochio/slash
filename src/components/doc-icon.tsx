import { FileText, PenTool } from "lucide-react";
import { AppleEmoji } from "@/components/apple-emoji";
import { cn } from "@/lib/utils";

export function DocIcon({
  icon,
  kind,
  size = 18,
  className,
}: {
  icon?: string;
  /** Sem emoji, páginas-canvas ganham o ícone de caneta. */
  kind?: "page" | "canvas";
  size?: number;
  className?: string;
}) {
  if (icon) return <AppleEmoji emoji={icon} size={size} className={className} />;
  const Fallback = kind === "canvas" ? PenTool : FileText;
  return <Fallback className={cn("shrink-0 text-muted", className)} style={{ width: size - 2, height: size - 2 }} />;
}

export function docTitle(title: string) {
  return title.trim() || "Sem título";
}
