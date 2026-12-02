import { englishAdminMessages, type AdminMessageKey } from "../../core/admin-messages";

/** Named placeholders can be reordered in translations. */
export type Translate = (message: string, values?: Record<string, string | number>) => string;

export const english: Translate = (message, values) => translate(undefined, message, values);

export function translate(dictionary: Record<string, string> | undefined, message: string, values?: Record<string, string | number>): string {
  const pattern = dictionary && Object.hasOwn(dictionary, message) ? dictionary[message]! : Object.hasOwn(englishAdminMessages, message) ? englishAdminMessages[message as AdminMessageKey] : message;
  return values ? pattern.replace(/\{(\w+)\}/g, (original, key: string) => Object.hasOwn(values, key) ? String(values[key]) : original) : pattern;
}
