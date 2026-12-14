import { z } from "zod";
import type { KeySystem } from "./platform";

export const dictationKeySchema = z.enum(["AltRight", "MetaRight", "ControlRight"]);
export type DictationKey = z.infer<typeof dictationKeySchema>;
export const dictationSettingsSchema = z.object({ enabled: z.boolean(), key: dictationKeySchema });

/**
 * A dictation key's press heard while focus is in a card's or a panel's frame,
 * which the window's page hears nothing of (docs/composer.md, "Where the
 * words go"): the key going down or up in the frame named, or, while one is
 * down, another key pressed with it.
 */
export const frameDictationKeySchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("down"),
    code: dictationKeySchema,
    repeat: z.boolean(),
    frame: z.uuid(),
  }),
  z.object({ type: z.literal("up"), code: dictationKeySchema, frame: z.uuid() }),
  z.object({ type: z.literal("other"), escape: z.boolean() }),
]);
export type FrameDictationKey = z.infer<typeof frameDictationKeySchema>;
export type DictationSettings = z.infer<typeof dictationSettingsSchema>;
export const DEFAULT_DICTATION: DictationSettings = { enabled: true, key: "AltRight" };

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

/**
 * The spacing a dictated transcript lands with (docs/composer.md, "Voice"),
 * as regular expression sources for one character: no space goes before the
 * words after an `opening` one, nor after them before a `closing` one. The
 * window's fields and a frame's bridge place words by the same two.
 */
export const DICTATION_SPACING = {
  opening: "[\\s([{]",
  closing: "[\\s.,;:!?)\\]}]",
} as const;

/** The keys Settings' Dictation key takes, as its prompt names them. */
export function dictationKeyChoices(words: KeySystem = "mac"): string {
  const [first, second, third] = dictationKeySchema.options.map((key) =>
    dictationKeyLabel(key, words),
  );
  return `${first}, ${second} or ${third}`;
}
/** What Settings' Dictation key button says while it waits for the new key. */
export const DICTATION_KEY_PICKING = "press a key…";
