import { describe, expect, it } from "vitest";
import {
  parseWordList,
  respell,
  WORD_LIST_MAX_CHARS,
  WORD_LIST_MAX_WORDS,
  wordListSchema,
  wordListTooLong,
} from "./wordList";

/**
 * Dictation takes the person's own words and writes near misses of them their
 * way, without rewriting ordinary words (the dictation word list; transcripts
 * are what Whisper wrote for recordings of macOS's voices saying them).
 */

const WORDS = ["Ballnconnect", "Infinitary", "Revvo", "Grâce", "Chartroom"];
/** The words of these transcripts that are everyday English or French. */
const ORDINARY = new Set(
  "i asked to fix the login page and we watched it with grace universe stretches out infinity keep ball rolling connect printer in chart room le bateau file vers l infini grâce à un bon vent on livre application la semaine prochaine".split(
    " ",
  ),
);
const written = (text: string) => respell(text, WORDS, (word) => ORDINARY.has(word.toLowerCase()));

describe("respell", () => {
  it.each([
    [
      "I asked Infinitari to fix the Revo login page.",
      "I asked Infinitary to fix the Revvo login page.",
    ],
    [
      "On livre l'application Balne Connect la semaine prochaine.",
      "On livre l'application Ballnconnect la semaine prochaine.",
    ],
    ["We ship the Balon-Connect mobile app.", "We ship the Ballnconnect mobile app."],
    ["the chartroom", "the Chartroom"],
  ])("writes a near miss the listed way: %s", (heard, expected) => {
    expect(written(heard)).toBe(expected);
  });

  it.each([
    "The universe stretches out to infinity, and we watched it with grace.",
    "Keep the ball rolling and connect the printer in the chart room.",
    "Le bateau file vers l'infini grâce à un bon vent.",
  ])("leaves ordinary words that sound like listed ones: %s", (heard) => {
    expect(written(heard)).toBe(heard);
  });

  it("does not join words across punctuation", () => {
    expect(written("Balne. Connect the printer")).toBe("Balne. Connect the printer");
  });
});

describe("parseWordList", () => {
  it("reads one word or name a line or between commas, once each", () => {
    expect(parseWordList(" Ballnconnect \n\nRevvo, Claude   Code\nRevvo\n")).toEqual([
      "Ballnconnect",
      "Revvo",
      "Claude Code",
    ]);
  });

  it("keeps what fits the limits and says when some did not", () => {
    const many = Array.from({ length: WORD_LIST_MAX_WORDS + 1 }, (_, i) => `w${i}`).join("\n");
    expect(parseWordList(many)).toHaveLength(WORD_LIST_MAX_WORDS);
    expect(wordListTooLong(many)).toBe(true);
    const long = `${"a".repeat(WORD_LIST_MAX_CHARS)}\nRevvo`;
    expect(wordListTooLong(long)).toBe(true);
    expect(wordListSchema.safeParse(parseWordList(long)).success).toBe(true);
    expect(wordListSchema.safeParse(long.split("\n")).success).toBe(false);
    expect(wordListTooLong("Ballnconnect\nRevvo")).toBe(false);
  });
});
