import { z } from "zod";
import type { KeySystem } from "./platform";
import { type Vocabulary, wordListSchema } from "./wordList";

export const dictationKeySchema = z.enum(["AltRight", "MetaRight", "ControlRight"]);
export type DictationKey = z.infer<typeof dictationKeySchema>;
export const dictationSettingsSchema = z.object({
  enabled: z.boolean(),
  key: dictationKeySchema,
  /** The person's own words; absent until they list one. */
  words: wordListSchema.optional(),
  /** Whether near misses of those words are respelled after decoding; off when absent. */
  replace: z.boolean().optional(),
});
export type DictationSettings = z.infer<typeof dictationSettingsSchema>;
export const DEFAULT_DICTATION: DictationSettings = { enabled: true, key: "AltRight" };

/** What the recognizer is told of the person's words. */
export function dictationVocabulary({
  words = [],
  replace = false,
}: DictationSettings): Vocabulary {
  return { words, replace };
}

export function dictationKeyCap(key: DictationKey, words: KeySystem = "mac"): string {
  return words === "mac"
    ? { AltRight: "⌥", MetaRight: "⌘", ControlRight: "⌃" }[key]
    : { AltRight: "Alt", MetaRight: "Super", ControlRight: "Ctrl" }[key];
}

/**
 * Whether the key also holds shortcuts: right ⌘ and right ⌃ (right Super and
 * right Ctrl on Linux) do, so a press of one records only once it is clearly
 * not one (docs/composer.md, "Voice"). Right ⌥ types characters instead, and
 * records the moment it goes down.
 */
export function dictationKeyHoldsShortcuts(key: DictationKey): boolean {
  return key !== "AltRight";
}

export function dictationKeyLabel(key: DictationKey, words: KeySystem = "mac"): string {
  return `right ${dictationKeyCap(key, words)}`;
}

/** The keys Settings' Dictation key takes, as its prompt names them. */
export function dictationKeyChoices(words: KeySystem = "mac"): string {
  const [first, second, third] = dictationKeySchema.options.map((key) =>
    dictationKeyLabel(key, words),
  );
  return `${first}, ${second} or ${third}`;
}
/** What Settings' Dictation key button says while it waits for the new key. */
export const DICTATION_KEY_PICKING = "press a key…";
