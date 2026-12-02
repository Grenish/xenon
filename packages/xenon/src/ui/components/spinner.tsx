"use client";

// Adapted from shadcn/ui (MIT), Base UI variant.
import { useTranslation } from "../admin/language";
import { cn } from "../lib/utils"
import { RiLoaderLine } from "@remixicon/react"

function Spinner({ className, ...props }: React.ComponentProps<typeof RiLoaderLine>) {
  const tr = useTranslation();
  return (
    <RiLoaderLine data-slot="spinner" role="status" aria-label={tr("spinner.loading")} className={cn("xe:size-4 xe:animate-spin", className)} {...props} />
  )
}

export { Spinner }
