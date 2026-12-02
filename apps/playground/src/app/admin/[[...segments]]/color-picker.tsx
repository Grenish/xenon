"use client";

import type { FieldInputProps } from "xenon-cms/next";

/** A custom admin input (#27) for fields with `admin: { component: "color-picker" }`. */
export function ColorPicker({ id, value, onChange, disabled, ...aria }: FieldInputProps) {
  const color = typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : "#3b82f6";
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8 }} data-color-picker>
      <input
        id={id}
        type="color"
        value={color}
        disabled={disabled}
        aria-invalid={aria["aria-invalid"]}
        aria-describedby={aria["aria-describedby"]}
        onChange={(event) => onChange(event.target.value)}
        style={{ width: 40, height: 32, border: "1px solid rgb(0 0 0 / 0.15)", borderRadius: 6, padding: 2, background: "transparent" }}
      />
      <code style={{ fontSize: 12 }}>{typeof value === "string" && value ? value : "Not set"}</code>
      {typeof value === "string" && value ? (
        <button type="button" disabled={disabled} onClick={() => onChange(null)} style={{ fontSize: 12, textDecoration: "underline" }}>
          Clear
        </button>
      ) : null}
    </div>
  );
}
