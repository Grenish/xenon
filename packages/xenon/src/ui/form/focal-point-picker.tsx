"use client";

import { useTranslation } from "../admin/language";
import { useRef, useState } from "react";
import { RiFocus3Line, RiRestartLine } from "@remixicon/react";
import { formatObjectPosition } from "../../core/image";
import { Button } from "../components/button";
import { cn } from "../lib/utils";

export interface FocalPoint {
  x: number;
  y: number;
}

export interface FocalPointPickerProps {
  /** Image URL (saved URL or browser object URL). */
  src: string;
  /** Accessible description of the image. */
  alt?: string;
  /** Current normalized focal point (`0`–`1` on both axes). */
  value: FocalPoint;
  /** Called whenever the user drags, clicks, nudges, or resets the focal point. */
  onChange(next: FocalPoint): void;
  disabled?: boolean;
  /** Optional intrinsic dimensions to display alongside coordinates. */
  width?: number | null;
  height?: number | null;
  /** Optional blur placeholder data URL (shown as an indicator when present). */
  blurDataURL?: string | null;
}

function clamp(n: number): number {
  return Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;
}

function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

/**
 * Interactive focal point picker for upload images (#25).
 * Supports pointer click/drag and keyboard arrow nudging, with live square and widescreen crop previews.
 */
export function FocalPointPicker({
  src,
  alt = "Focal point preview",
  value,
  onChange,
  disabled,
  width,
  height,
  blurDataURL,
}: FocalPointPickerProps) {
  const tr = useTranslation();
  const frameRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);

  const objectPosition = formatObjectPosition(value.x, value.y);
  const isCentered = Math.abs(value.x - 0.5) < 0.002 && Math.abs(value.y - 0.5) < 0.002;

  function updateFromPointer(clientX: number, clientY: number) {
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const x = clamp((clientX - rect.left) / rect.width);
    const y = clamp((clientY - rect.top) / rect.height);
    onChange({ x, y });
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (disabled) return;
    const step = event.shiftKey ? 0.05 : 0.02;
    switch (event.key) {
      case "ArrowLeft":
        event.preventDefault();
        onChange({ x: clamp(value.x - step), y: value.y });
        break;
      case "ArrowRight":
        event.preventDefault();
        onChange({ x: clamp(value.x + step), y: value.y });
        break;
      case "ArrowUp":
        event.preventDefault();
        onChange({ x: value.x, y: clamp(value.y - step) });
        break;
      case "ArrowDown":
        event.preventDefault();
        onChange({ x: value.x, y: clamp(value.y + step) });
        break;
      case "Home":
      case "0":
        event.preventDefault();
        onChange({ x: 0.5, y: 0.5 });
        break;
    }
  }

  return (
    <div className="xe:flex xe:flex-col xe:gap-3 xe:rounded-lg xe:border xe:border-border xe:bg-card xe:p-4">
      <div className="xe:flex xe:flex-wrap xe:items-center xe:justify-between xe:gap-2">
        <div className="xe:flex xe:items-center xe:gap-2">
          <RiFocus3Line className="xe:size-4 xe:text-muted-foreground" aria-hidden />
          <div>
            <h2 className="xe:text-[14px] xe:font-semibold">{tr("focalPointPicker.focalPoint")}</h2>
            <p className="xe:text-xs xe:text-muted-foreground">
              {tr("focalPointPicker.clickOrDragOnTheImageToKeepTheSubjectCentered")}
            </p>
          </div>
        </div>
        <div className="xe:flex xe:items-center xe:gap-2">
          <span className="xe:rounded-md xe:bg-muted xe:px-2 xe:py-1 xe:font-mono xe:text-xs xe:tabular-nums xe:text-muted-foreground">
            {pct(value.x)} × {pct(value.y)}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || isCentered}
            onClick={() => onChange({ x: 0.5, y: 0.5 })}
          >
            <RiRestartLine data-icon="inline-start" />
            {tr("focalPointPicker.resetCenter")}
          </Button>
        </div>
      </div>

      <div className="xe:grid xe:gap-4 xe:sm:grid-cols-[minmax(0,1fr)_9.5rem]">
        <div className="xe:flex xe:items-center xe:justify-center xe:rounded-md xe:bg-muted/40 xe:p-2">
          <div
            ref={frameRef}
            role="application"
            tabIndex={disabled ? -1 : 0}
            aria-label={tr("focalPointPicker.focalPointPickerCurrentlyHorizontalAndVerticalUseArrowKeysTo", { value: pct(value.x), value2: pct(value.y) })}
            onKeyDown={onKeyDown}
            onPointerDown={(event) => {
              if (disabled || event.button !== 0) return;
              try {
                event.currentTarget.setPointerCapture(event.pointerId);
              } catch {
                // Synthetic pointer events may not carry an active pointer id.
              }
              setDragging(true);
              updateFromPointer(event.clientX, event.clientY);
            }}
            onPointerMove={(event) => {
              if (!dragging || disabled) return;
              updateFromPointer(event.clientX, event.clientY);
            }}
            onPointerUp={(event) => {
              if (!dragging) return;
              try {
                if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                  event.currentTarget.releasePointerCapture(event.pointerId);
                }
              } catch {
                // ignore
              }
              setDragging(false);
            }}
            onPointerCancel={() => setDragging(false)}
            className={cn(
              "xe:relative xe:inline-block xe:max-h-72 xe:max-w-full xe:touch-none xe:select-none xe:overflow-hidden xe:rounded xe:outline-none xe:focus-visible:ring-2 xe:focus-visible:ring-ring",
              disabled ? "xe:cursor-default xe:opacity-80" : dragging ? "xe:cursor-grabbing" : "xe:cursor-crosshair",
            )}
          >
            <img
              src={src}
              alt={alt}
              draggable={false}
              className="xe:block xe:max-h-72 xe:max-w-full xe:object-contain xe:pointer-events-none"
            />
            {/* Subtle crosshair guides */}
            <span
              aria-hidden
              className="xe:pointer-events-none xe:absolute xe:inset-y-0 xe:w-px xe:bg-white/60 xe:shadow-[0_0_2px_rgba(0,0,0,0.65)]"
              style={{ left: `${value.x * 100}%` }}
            />
            <span
              aria-hidden
              className="xe:pointer-events-none xe:absolute xe:inset-x-0 xe:h-px xe:bg-white/60 xe:shadow-[0_0_2px_rgba(0,0,0,0.65)]"
              style={{ top: `${value.y * 100}%` }}
            />
            {/* Focal handle */}
            <span
              aria-hidden
              data-testid="focal-point-handle"
              className={cn(
                "xe:pointer-events-none xe:absolute xe:size-6 xe:-translate-x-1/2 xe:-translate-y-1/2 xe:rounded-full xe:border-2 xe:border-white xe:bg-primary/40 xe:shadow-[0_0_0_1px_rgba(0,0,0,0.55),0_2px_6px_rgba(0,0,0,0.45)] xe:transition-transform",
                dragging && "xe:scale-110",
              )}
              style={{ left: `${value.x * 100}%`, top: `${value.y * 100}%` }}
            >
              <span className="xe:absolute xe:top-1/2 xe:left-1/2 xe:size-1.5 xe:-translate-x-1/2 xe:-translate-y-1/2 xe:rounded-full xe:bg-white" />
            </span>
          </div>
        </div>

        {/* Live crop previews */}
        <div className="xe:flex xe:flex-row xe:gap-3 xe:sm:flex-col">
          <div className="xe:flex xe:flex-1 xe:flex-col xe:gap-1">
            <span className="xe:text-[11px] xe:font-medium xe:text-muted-foreground">{tr("focalPointPicker.square11")}</span>
            <div className="xe:aspect-square xe:overflow-hidden xe:rounded xe:border xe:border-border xe:bg-muted">
              <img
                src={src}
                alt=""
                draggable={false}
                className="xe:size-full xe:object-cover"
                style={{ objectPosition }}
              />
            </div>
          </div>
          <div className="xe:flex xe:flex-1 xe:flex-col xe:gap-1">
            <span className="xe:text-[11px] xe:font-medium xe:text-muted-foreground">{tr("focalPointPicker.wide169")}</span>
            <div className="xe:aspect-video xe:overflow-hidden xe:rounded xe:border xe:border-border xe:bg-muted">
              <img
                src={src}
                alt=""
                draggable={false}
                className="xe:size-full xe:object-cover"
                style={{ objectPosition }}
              />
            </div>
          </div>
        </div>
      </div>

      {width || height || blurDataURL ? (
        <div className="xe:flex xe:flex-wrap xe:items-center xe:gap-3 xe:border-t xe:border-border xe:pt-2.5 xe:text-xs xe:text-muted-foreground">
          {width && height ? (
            <span className="xe:tabular-nums">
              {width} × {height}{tr("focalPointPicker.px")}
            </span>
          ) : null}
          {blurDataURL ? (
            <span className="xe:inline-flex xe:items-center xe:gap-1.5">
              <img
                src={blurDataURL}
                alt=""
                className="xe:size-4 xe:rounded-xs xe:border xe:border-border xe:object-cover"
              />
              {tr("focalPointPicker.blurPlaceholderReady")}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
