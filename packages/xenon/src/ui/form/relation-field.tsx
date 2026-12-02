"use client";

import { useMemo, useRef, useState } from "react";
import { RiAddLine, RiCloseLine } from "@remixicon/react";
import { toast } from "sonner";
import { isConditionMet } from "../../core/condition";
import { useTranslation } from "../admin/language";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "../components/combobox";
import { Spinner } from "../components/spinner";
import { useAdmin } from "../shared/admin-context";
import type { ClientCollection } from "../shared/client-config";
import type { DocSummary } from "../shared/services";
import type { FieldInputProps } from "./field-types";
import { translationValue, withTranslation } from "./locale-values";
import { initialData, validateFields } from "./model";
import { useDocumentSearch } from "./use-document-search";

type PickerItem = DocSummary | { create: true; title: string };

/** Only offer a one-step create when the collection can be filled from the typed title. */
export function relationCreateData(target: ClientCollection | undefined, title: string): Record<string, unknown> | undefined {
  if (!target || target.upload || !title) return;
  const field = target.fields.find((f) => f.name === target.admin.useAsTitle);
  if (!field || field.type !== "text" || field.admin.hidden || field.admin.readOnly) return;
  const data = { [field.name]: withTranslation(field, undefined, title) };
  const form = { ...initialData(target, null), ...data };
  if (field.admin.condition) {
    const siblings = Object.fromEntries(target.fields.map((f) => [f.name, translationValue(f, form[f.name])]));
    if (!isConditionMet(field.admin.condition, siblings)) return;
  }
  const errors = validateFields(target.fields, form, false);
  if (!Object.keys(errors).length) return data;
}

export function RelationField(props: FieldInputProps) {
  const tr = useTranslation();
  const { collections, services } = useAdmin();
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState("");
  const submitting = useRef(false);
  const [created, setCreated] = useState<DocSummary[]>([]);
  const ids = props.field.hasMany ? Array.isArray(props.value) ? props.value as string[] : [] : typeof props.value === "string" ? [props.value] : [];
  const disabled = props.disabled || props.field.admin.readOnly;
  const collection = props.field.relationTo ?? "";
  const target = collections.find((c) => c.slug === collection);
  const name = query.trim();
  const allowCreate = !!services.quickCreate && props.field.admin.allowCreate !== false && !disabled;
  const createData = useMemo(() => allowCreate ? relationCreateData(target, name) : undefined, [allowCreate, target, name]);
  const search = useDocumentSearch(collection ? { collection, query, limit: 20, createData } : null);
  const selected = useDocumentSearch(ids.length ? { collection, ids } : null, 0);
  const byId = useMemo(() => new Map([...created, ...selected.result.docs, ...search.result.docs].map((doc) => [doc.id, doc])), [created, selected.result.docs, search.result.docs]);
  const items: PickerItem[] = [...search.result.docs];
  const matchingTitle = search.result.docs.some((doc) => doc.title.trim().toLowerCase() === name.toLowerCase());
  if (createData && search.result.canCreate && !search.loading && !search.error && !matchingTitle) {
    items.push({ create: true, title: name });
  }

  function select(doc: DocSummary) {
    props.onChange(props.field.hasMany ? [...new Set([...ids, doc.id])] : doc.id);
    setQuery("");
  }

  async function create(title: string) {
    if (!target || !createData || !services.quickCreate || submitting.current) return;
    submitting.current = true;
    setCreating(title);
    try {
      const result = await services.quickCreate({ collection, data: createData });
      if (!result.ok) {
        toast.error(tr("relationField.createFailed", { value: title }), { description: result.error.message });
        return;
      }
      const doc = result.data;
      if (!doc) {
        setQuery("");
        search.reload();
        toast.info(tr("relationField.createdUnavailable", { value: title }));
        return;
      }
      const field = target.fields.find((f) => f.name === target.admin.useAsTitle);
      const stored = field && translationValue(field, doc.data[field.name]);
      const summary = { id: doc.id, title: typeof stored === "string" ? stored : title, status: doc.status, updatedAt: doc.updatedAt };
      setCreated((previous) => [...previous, summary]);
      select(summary);
      search.reload();
      toast.success(tr("relationField.created", { value: summary.title }));
    } catch {
      toast.error(tr("relationField.createFailed", { value: title }));
    } finally {
      submitting.current = false;
      setCreating("");
    }
  }

  function choose(item: PickerItem | null) {
    if (!item || disabled || submitting.current) return;
    if ("create" in item) void create(item.title);
    else select(item);
  }

  return <div className="xe:flex xe:flex-col xe:gap-2">
    {ids.length ? <div className="xe:flex xe:flex-wrap xe:gap-1.5">{ids.map((id) => <Badge key={id} variant="secondary">
      {byId.get(id)?.title ?? (selected.loading ? tr("common.loading") : tr("relationField.unavailableItem"))}
      {!disabled ? <Button type="button" variant="ghost" size="icon-xs" disabled={!!creating} aria-label={tr("common.remove", { value: byId.get(id)?.title ?? "item" })} onClick={() => props.onChange(props.field.hasMany ? ids.filter((value) => value !== id) : null)}><RiCloseLine /></Button> : null}
    </Badge>)}</div> : null}
    <Combobox<PickerItem> items={items} value={null} disabled={disabled || !!creating} inputValue={query} onInputValueChange={setQuery}
      onValueChange={choose} itemToStringLabel={(item) => item.title} itemToStringValue={(item) => "create" in item ? "create" : `doc:${item.id}`} filter={null}>
      <ComboboxInput id={props.id} aria-labelledby={`${props.id}-label`} aria-invalid={props["aria-invalid"]} aria-describedby={props["aria-describedby"]}
        placeholder={props.field.admin.placeholder ?? tr("relationField.searchForAnItem")} disabled={disabled || !!creating} />
      <ComboboxContent><ComboboxEmpty>{search.loading ? tr("common.searching") : search.error || tr("relationField.noMatchingItems")}</ComboboxEmpty>
        <ComboboxList>{(item: PickerItem) => "create" in item
          ? <ComboboxItem key="create" value={item}><RiAddLine className="xe:size-4 xe:text-muted-foreground" />{tr("relationField.create", { value: item.title })}</ComboboxItem>
          : <ComboboxItem key={`doc:${item.id}`} value={item} disabled={ids.includes(item.id)}>{item.title}</ComboboxItem>}</ComboboxList>
      </ComboboxContent>
    </Combobox>
    {creating ? <p role="status" className="xe:flex xe:items-center xe:gap-2 xe:text-xs xe:text-muted-foreground"><Spinner className="xe:size-3" />{tr("relationField.creating", { value: creating })}</p> : null}
    {selected.error ? <p role="alert" className="xe:text-xs xe:text-destructive">{selected.error}</p> : null}
  </div>;
}
