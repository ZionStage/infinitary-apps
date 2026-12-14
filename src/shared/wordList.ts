import { z } from "zod";

/**
 * The person's own words for dictation (docs/composer.md, "Your words"): how
 * they are kept, the prior text Whisper reads before a recording, and the
 * respelling of near misses after decoding.
 */

/** The most words a list keeps, and the most characters it may hold in all. */
export const WORD_LIST_MAX_WORDS = 100;
export const WORD_LIST_MAX_CHARS = 500;

export const wordListSchema = z
  .array(z.string().max(WORD_LIST_MAX_CHARS))
  .max(WORD_LIST_MAX_WORDS)
  .refine((words) => words.join("").length <= WORD_LIST_MAX_CHARS, "The word list is too long.");

export const vocabularySchema = z.object({ words: wordListSchema, replace: z.boolean() });

/** Every word or name typed, one per line (commas work too), trimmed and without repeats. */
function entries(typed: string): string[] {
  const words = typed.split(/[\n,]/).map((line) => line.replace(/\s+/g, " ").trim());
  return [...new Set(words.filter(Boolean))];
}

/** The list as typed, up to the first word that passes a limit above. */
export function parseWordList(typed: string): string[] {
  const words: string[] = [];
  let chars = 0;
  for (const word of entries(typed)) {
    chars += word.length;
    if (words.length === WORD_LIST_MAX_WORDS || chars > WORD_LIST_MAX_CHARS) break;
    words.push(word);
  }
  return words;
}

/** Whether words typed are left out of the list for being past a limit. */
export function wordListTooLong(typed: string): boolean {
  return entries(typed).length > parseWordList(typed).length;
}

/** The text Whisper is told came before the recording, which leads it to these spellings. */
export function priorText(words: readonly string[]): string {
  return ` ${words.join(", ")}.`;
}

/** The person's words, and whether near misses are respelled after decoding. */
export type Vocabulary = z.infer<typeof vocabularySchema>;

export const NO_VOCABULARY: Vocabulary = { words: [], replace: false };

/** How alike a heard run's letters must be to a listed word's to take its spelling. */
const ALIKE = 0.8;
/** The most heard words one listed word can have been split into. */
const RUN_WORDS = 3;

/** Letters and digits alone, without case or accents. */
function folded(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .toLowerCase();
}

/** Edit distance, as the share of the longer spelling that is the same. */
function alikeness(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const swap = (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      next.push(Math.min(swap, (row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1));
    }
    row = next;
  }
  return 1 - (row[b.length] ?? 0) / Math.max(a.length, b.length);
}

/**
 * `text` with its near misses written as the listed words are: a run of up to
 * three words whose letters are nearly a listed word's. A run of nothing but
 * ordinary words stays, so "grace" and "chart room" are not rewritten; the
 * closest runs are taken first, so a neighbor is never swallowed.
 */
export function respell(
  text: string,
  words: readonly string[],
  ordinary: (heard: string) => boolean,
): string {
  const heard = [...text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)].map((match) => ({
    word: match[0],
    from: match.index,
    to: match.index + match[0].length,
  }));
  const targets = words.map((word) => ({ word, letters: folded(word) }));
  const matches: Array<{ from: number; to: number; word: string; score: number }> = [];
  for (let first = 0; first < heard.length; first++) {
    for (let last = first; last < Math.min(heard.length, first + RUN_WORDS); last++) {
      const run = heard.slice(first, last + 1);
      const { from } = run[0] as (typeof run)[number];
      const { to } = run[run.length - 1] as (typeof run)[number];
      // A run never reaches across punctuation: a space, hyphen or apostrophe only.
      if (!/^(?:[\p{L}\p{M}\p{N}]|[ '’-])+$/u.test(text.slice(from, to))) break;
      const letters = folded(text.slice(from, to));
      const plain = run.every(({ word }) => ordinary(word));
      for (const target of targets) {
        const exact = text.slice(from, to) === target.word;
        const score = exact ? 2 : alikeness(letters, target.letters);
        if (score >= ALIKE && (exact || !plain))
          matches.push({ from, to, word: target.word, score });
      }
    }
  }
  const taken: typeof matches = [];
  for (const match of matches.sort((a, b) => b.score - a.score)) {
    if (taken.every((other) => match.to <= other.from || match.from >= other.to)) taken.push(match);
  }
  return taken
    .sort((a, b) => b.from - a.from)
    .reduce((out, { from, to, word }) => out.slice(0, from) + word + out.slice(to), text);
}
