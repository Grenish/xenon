"use client";

import { useAdminLanguage } from "../admin/language";
import { FallbackHint } from "./locale-switcher";
import { translationValue, withTranslation } from "./locale-values";
import { createContext, useContext, useId } from "react";
import { isConditionMet } from "../../core/condition";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "../components/field";
import { useFieldComponent } from "../shared/admin-extensions";
import type { ClientField } from "../shared/client-config";
import { FieldAiActions } from "./ai-actions";
import { BooleanField, NumberField, SelectField, TextareaField, TextField } from "./basic-fields";
import { ArrayField, BlocksField, GroupField } from "./container-fields";
import { MediaField } from "./media-field";
import { fieldPath } from "./model";
import { RelationField } from "./relation-field";
import { RichTextEditor } from "./rich-text-editor";
import { DateField, EmailField, JsonField, UrlField } from "./scalar-fields";
import type { FieldInputProps } from "./field-types";

export interface FormRendererProps {
  fields: ClientField[];
  data: Record<string, unknown>;
  onChange(name: string, value: unknown): void;
  /** Errors keyed by dotted path (`title`, `seo.title`, `links.0.href`). */
  errors?: Record<string, string>;
  disabled?: boolean;
  /** Dotted path of the object being rendered (nested groups, rows and blocks). */
  path?: string;
}

function Control(props: FieldInputProps) {
  // A custom input registered for `admin.component` (#27) replaces the built-in one.
  const Custom = useFieldComponent(props.field.admin.component);
  if (Custom) return <Custom {...props} />;
  switch (props.field.type) {
    case "text": return <TextField {...props} />;
    case "textarea": return <TextareaField {...props} />;
    case "number": return <NumberField {...props} />;
    case "boolean": return <BooleanField {...props} />;
    case "select": return <SelectField {...props} />;
    case "richText": return <RichTextEditor {...props} />;
    case "media": return <MediaField {...props} />;
    case "relation": return <RelationField {...props} />;
    case "date": return <DateField {...props} />;
    case "email": return <EmailField {...props} />;
    case "url": return <UrlField {...props} />;
    case "json": return <JsonField {...props} />;
    case "group": return <GroupField {...props} />;
    case "array": return <ArrayField {...props} />;
    case "blocks": return <BlocksField {...props} />;
  }
}

const RequiredTranslation = createContext(true);
const isContainer = (field: ClientField) => field.type === "group" || field.type === "array" || field.type === "blocks";

export function FormRenderer({ fields, data, onChange, errors = {}, disabled, path }: FormRendererProps) {
  const prefix = useId();
  const { locale } = useAdminLanguage();
  const parentRequired = useContext(RequiredTranslation);
  const siblings = Object.fromEntries(fields.map(f => [f.name, translationValue(f, data[f.name], locale)]));
  // `admin.condition` is evaluated against this object's data, so fields appear and disappear as you type.
  return <FieldGroup>{fields.filter((field) => !field.admin.hidden && isConditionMet(field.admin.condition, siblings)).map((field) => {
    const name = fieldPath(path, field.name);
    const code = locale ?? field.defaultLocale;
    const key = field.localized && code ? fieldPath(name, code) : name;
    const id = `xe-field-${prefix}-${field.name}`;
    const error = errors[key];
    const description = field.admin.description;
    const describedBy = [description ? `${id}-description` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;
    const requiredHere = parentRequired && (!field.localized || code === field.defaultLocale);
    const required = field.required && requiredHere ? <span className="xe:text-muted-foreground" aria-hidden="true">*</span> : null;
    const control = <><Control key={key} field={field} id={id} value={siblings[field.name]} onChange={(value) => onChange(field.name, withTranslation(field, data[field.name], value, code))} disabled={disabled}
      aria-invalid={!!error} aria-describedby={describedBy} path={key} errors={errors} /><FallbackHint field={field} value={data[field.name]} /></>;
    if (isContainer(field)) {
      // Containers hold several controls, so they are a labelled fieldset rather than a label + input.
      return <FieldSet key={field.name} data-invalid={!!error} aria-describedby={describedBy} className="xe:gap-2">
        <FieldLegend variant="label" className="xe:mb-0">{field.label}{required}</FieldLegend>
        {description ? <FieldDescription id={`${id}-description`} className="xe:-mt-1">{description}</FieldDescription> : null}
        <RequiredTranslation.Provider value={requiredHere}>{control}</RequiredTranslation.Provider>
        {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
      </FieldSet>;
    }
    return <Field key={field.name} data-invalid={!!error} data-disabled={disabled || field.admin.readOnly}>
      <div className="xe:flex xe:items-center xe:justify-between xe:gap-2">
        <FieldLabel id={`${id}-label`} htmlFor={id}>{field.label}{required}</FieldLabel>
        <FieldAiActions field={field} path={name} value={siblings[field.name]} disabled={disabled} onApply={(next) => onChange(field.name, withTranslation(field, data[field.name], next, code))} />
      </div>
      {control}
      {description ? <FieldDescription id={`${id}-description`}>{description}</FieldDescription> : null}
      {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
    </Field>;
  })}</FieldGroup>;
}
