import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createRecognizerHandler,
  type NextTokenScores,
  RECOGNIZER_IDLE_MS,
  RecognizerClient,
  type RecognizerRequest,
  type RecognizerResponse,
  type StartRecognizer,
  type Transcriber,
  WHISPER_SAMPLE_RATE,
  WHISPER_TRANSCRIBE_OPTIONS,
  type WhisperTokens,
  type WhisperTranscribeOptions,
} from "./voiceRecognizer";

/**
 * Whisper's special tokens as the pinned model revision's
 * generation_config.json numbers them (VOICE_MODEL_REVISION in
 * src/main/voice/voiceModelService.ts), its languages cut to those the
 * readings below name.
 */
const PINNED_TOKENS = {
  decoder_start_token_id: 50258,
  lang_to_id: { "<|en|>": 50259, "<|zh|>": 50260, "<|ko|>": 50264, "<|ja|>": 50266 },
  task_to_id: { translate: 50359, transcribe: 50360 },
} satisfies WhisperTokens;

/** The pinned model's vocabulary size (its config.json). */
const PINNED_VOCABULARY = 51_866;

/**
 * The pinned model's four highest next-token scores after
 * <|startoftranscript|>, read on a 19 s Mandarin recording spoken by
 * macOS's Tingting voice (INF-608): every one a language, <|zh|> far ahead.
 */
const MANDARIN_READINGS = { "<|zh|>": 17.64, "<|en|>": 10.89, "<|ja|>": 9.81, "<|ko|>": 8.9 };

/** A batch of one sequence, as transformers.js returns it. */
const sequences = (ids: number[]): Awaited<ReturnType<Transcriber["model"]["generate"]>> => ({
  dims: [1, ids.length],
  tolist: () => [ids],
  slice: (_rows: null, [from, to]: [number, number]) => sequences(ids.slice(from, to)),
});

/**
 * A Whisper pipeline whose words come from `transcribe` and whose model
 * answers each request greedily from `readings` after the request's own
 * logits processors, as transformers.js's `generate` does. `heard` keeps
 * each request: how much audio it read, its prompt and its length.
 */
function whisperHearing(
  transcribe: (audio: Float32Array, options: WhisperTranscribeOptions) => Promise<unknown>,
  readings: Partial<Record<keyof typeof PINNED_TOKENS.lang_to_id, number>> = MANDARIN_READINGS,
) {
  const heard: Array<{ samples: number; prompt: number[]; steps: number }> = [];
  const asr: Transcriber = Object.assign(transcribe, {
    tokenizer: { encode: () => [] },
    processor: async (audio: Float32Array) => ({ input_features: audio }),
    model: {
      generation_config: PINNED_TOKENS,
      generate: async (request: Parameters<Transcriber["model"]["generate"]>[0]) => {
        heard.push({
          samples: (request.inputs as Float32Array).length,
          prompt: request.decoder_input_ids,
          steps: request.max_new_tokens,
        });
        const row = new Float32Array(PINNED_VOCABULARY);
        for (const [token, score] of Object.entries(readings)) {
          row[PINNED_TOKENS.lang_to_id[token as keyof typeof readings]] = score;
        }
        let scores: NextTokenScores = [{ data: row }];
        for (const process of request.logits_processor) {
          scores = process([request.decoder_input_ids], scores);
        }
        const chooseFrom = scores[0]?.data ?? row;
        let chosen = 0;
        for (let token = 1; token < chooseFrom.length; token++) {
          if ((chooseFrom[token] ?? 0) > (chooseFrom[chosen] ?? 0)) chosen = token;
        }
        return sequences([...request.decoder_input_ids, chosen]);
      },
    },
  });
  return { asr, heard };
}

/** A recognizer the test answers by hand, one per start. */
class FakeRecognizers {
  started: Array<{
    sent: RecognizerRequest[];
    stopped: boolean;
    reply: (index: number, response?: Partial<RecognizerResponse>) => void;
    fail: (error: Error) => void;
  }> = [];

  start: StartRecognizer = (events) => {
    const sent: RecognizerRequest[] = [];
    const recognizer = {
      sent,
      stopped: false,
      reply: (index: number, response: Partial<RecognizerResponse> = { type: "ready" }) =>
        events.message({ id: sent[index]?.id ?? -1, ...response } as RecognizerResponse),
      fail: (error: Error) => events.failed(error),
    };
    this.started.push(recognizer);
    return {
      post: (request) => sent.push(request),
      stop: () => {
        recognizer.stopped = true;
      },
    };
  };
}

describe("RecognizerClient", () => {
  let recognizers: FakeRecognizers;
  beforeEach(() => {
    vi.useFakeTimers();
    recognizers = new FakeRecognizers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts on first use, keeps the warm recognizer, and releases it after three idle minutes", async () => {
    const client = new RecognizerClient(recognizers.start);
    expect(recognizers.started).toHaveLength(0);
    const first = client.warmUp();
    const recognizer = recognizers.started[0];
    recognizer?.reply(0);
    await first;
    vi.advanceTimersByTime(120_000);
    const second = client.warmUp();
    recognizer?.reply(1);
    await second;
    expect(recognizers.started).toHaveLength(1);
    vi.advanceTimersByTime(RECOGNIZER_IDLE_MS - 1);
    expect(recognizer?.stopped).toBe(false);
    vi.advanceTimersByTime(1);
    expect(recognizer?.stopped).toBe(true);
    const third = client.warmUp();
    expect(recognizers.started).toHaveLength(2);
    recognizers.started[1]?.reply(0);
    await third;
  });

  it("never releases a recognizer with work pending, and answers each request by its id", async () => {
    const client = new RecognizerClient(recognizers.start);
    const audio = new Float32Array([0.1, 0.2]);
    const words = client.transcribe(audio);
    const recognizer = recognizers.started[0];
    expect(recognizer?.sent[0]).toMatchObject({ type: "transcribe", audio });
    vi.advanceTimersByTime(10 * RECOGNIZER_IDLE_MS);
    expect(recognizer?.stopped).toBe(false);
    recognizer?.reply(0, { type: "result", text: "fix the login page" });
    await expect(words).resolves.toBe("fix the login page");
    vi.advanceTimersByTime(RECOGNIZER_IDLE_MS);
    expect(recognizer?.stopped).toBe(true);
  });

  it("fails what a broken recognizer had pending and starts a fresh one next time", async () => {
    const client = new RecognizerClient(recognizers.start);
    const words = client.transcribe(new Float32Array(4));
    recognizers.started[0]?.fail(new Error("The voice helper stopped working."));
    await expect(words).rejects.toThrow("The voice helper stopped working.");
    const again = client.warmUp();
    expect(recognizers.started).toHaveLength(2);
    recognizers.started[1]?.reply(0);
    await again;
  });

  it("passes a recognizer's own error to the request it answers", async () => {
    const client = new RecognizerClient(recognizers.start);
    const words = client.transcribe(new Float32Array(4));
    recognizers.started[0]?.reply(0, { type: "error", message: "no device" });
    await expect(words).rejects.toThrow("no device");
  });

  it("ignores a released recognizer's late replies and failure", async () => {
    const client = new RecognizerClient(recognizers.start);
    const words = client.transcribe(new Float32Array(4));
    const old = recognizers.started[0];
    client.release(new Error("Voice was turned off."));
    await expect(words).rejects.toThrow("Voice was turned off.");
    expect(old?.stopped).toBe(true);
    const next = client.transcribe(new Float32Array(4));
    old?.reply(0, { type: "result", text: "stale" });
    old?.fail(new Error("exited"));
    recognizers.started[1]?.reply(0, { type: "result", text: "fresh" });
    await expect(next).resolves.toBe("fresh");
  });
});

describe("createRecognizerHandler", () => {
  const transcribe = (id: number, audio = new Float32Array(16)): RecognizerRequest => ({
    id,
    type: "transcribe",
    audio,
    words: [],
    replace: false,
  });

  it("answers ready and no words without weights, and looks for them again next time", async () => {
    const load = vi.fn(async (): Promise<Transcriber | null> => null);
    const handle = createRecognizerHandler(load);
    await expect(handle({ id: 1, type: "init" })).resolves.toEqual({ id: 1, type: "ready" });
    await expect(handle(transcribe(2))).resolves.toEqual({ id: 2, type: "result", text: "" });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("runs a transcription only after the warm-up pass has finished", async () => {
    const order: string[] = [];
    let finishWarmUp!: () => void;
    const asr = vi.fn((audio: Float32Array) => {
      if (audio.length === WHISPER_SAMPLE_RATE / 2) {
        order.push("warm-up started");
        return new Promise<unknown>((resolve) => {
          finishWarmUp = () => {
            order.push("warm-up finished");
            resolve({ text: "" });
          };
        });
      }
      order.push("transcription");
      return Promise.resolve({ text: "words" });
    });
    const handle = createRecognizerHandler(async () => whisperHearing(asr).asr);
    const warm = handle({ id: 1, type: "init" });
    const words = handle(transcribe(2));
    await vi.waitFor(() => expect(order).toEqual(["warm-up started"]));
    finishWarmUp();
    await warm;
    await expect(words).resolves.toMatchObject({ text: "words" });
    expect(order).toEqual(["warm-up started", "warm-up finished", "transcription"]);
  });

  it("answers a failed load as an error and tries again on the next request", async () => {
    const load = vi
      .fn<() => Promise<Transcriber | null>>()
      .mockRejectedValueOnce(new Error("no adapter"))
      .mockResolvedValue(whisperHearing(async () => ({ text: "again" })).asr);
    const handle = createRecognizerHandler(load);
    await expect(handle(transcribe(1))).resolves.toEqual({
      id: 1,
      type: "error",
      message: "no adapter",
    });
    await expect(handle(transcribe(2))).resolves.toEqual({ id: 2, type: "result", text: "again" });
  });

  it("decodes a recording in the language Whisper hears in it, not the library's English (INF-608)", async () => {
    // A 40 s recording: its language comes from its first 30 s window, its words from all of it.
    const recording = new Float32Array(40 * WHISPER_SAMPLE_RATE);
    const words = vi.fn<
      (audio: Float32Array, options: WhisperTranscribeOptions) => Promise<unknown>
    >(async () => ({ text: "请帮我检查语音输入的效果。" }));
    const whisper = whisperHearing(words, MANDARIN_READINGS);
    const handle = createRecognizerHandler(async () => whisper.asr);
    await expect(handle(transcribe(1, recording))).resolves.toEqual({
      id: 1,
      type: "result",
      text: "请帮我检查语音输入的效果。",
    });
    expect(whisper.heard).toEqual([
      {
        samples: WHISPER_TRANSCRIBE_OPTIONS.chunk_length_s * WHISPER_SAMPLE_RATE,
        prompt: [PINNED_TOKENS.decoder_start_token_id],
        steps: 1,
      },
    ]);
    // The recording is checked by identity: toHaveBeenCalledWith compares a typed array one
    // sample at a time even against itself, seconds for 640,000 samples on a loaded CI runner (INF-779).
    expect(words).toHaveBeenCalledTimes(1);
    const [decoded, options] = words.mock.calls[0] ?? [];
    expect(decoded).toBe(recording);
    expect(options).toEqual({
      ...WHISPER_TRANSCRIBE_OPTIONS,
      decoder_input_ids: [
        PINNED_TOKENS.decoder_start_token_id,
        PINNED_TOKENS.lang_to_id["<|zh|>"],
        PINNED_TOKENS.task_to_id.transcribe,
      ],
    });
  });
});

/** <|startofprev|> on the pinned model (its generation_config.json). */
const START_OF_PREVIOUS = 50362;
/** How likely the pinned model held a language token to come next, on a spoken sentence and on silence. */
const SPOKEN = 0.9991;
const SILENT = 0.943;

/**
 * A Whisper pipeline that, as transformers.js's does, runs the model once for
 * each 30 s window and keeps what it returns. `certainty` says how sure the
 * model is of a language in each window; `decoded` keeps each window's prompt
 * and the tokens the pipeline got back. The model writes one token, 7.
 */
function windowedWhisper(certainty: number[], text = "") {
  const decoded: Array<{
    prompt: number[];
    returned: number[];
    processors: Array<(ids: unknown[], scores: NextTokenScores) => NextTokenScores>;
  }> = [];
  const transcribe = async (_audio: Float32Array, options: WhisperTranscribeOptions) => {
    for (let window = 0; window < certainty.length; window++) {
      const prompt = options.decoder_input_ids ?? [];
      const sequences = await asr.model.generate({
        inputs: window,
        decoder_input_ids: prompt,
        max_new_tokens: 448,
        logits_processor: [],
      });
      const sent = decoded[window];
      if (sent) sent.returned = sequences.tolist()[0]?.map(Number) ?? [];
    }
    return { text };
  };
  const asr: Transcriber = Object.assign(transcribe, {
    // Only grace and Balne are one token here, Longname is six, and every other word, said and Connect included, is two.
    tokenizer: {
      encode: (input: string) =>
        /Longname/.test(input)
          ? [31, 32, 33, 34, 35, 36]
          : /grace|Balne/.test(input.trim())
            ? [1]
            : [1, 2],
    },
    processor: async () => ({ input_features: 0 }),
    model: {
      generation_config: { ...PINNED_TOKENS, prev_sot_token_id: START_OF_PREVIOUS },
      generate: async (request: Parameters<Transcriber["model"]["generate"]>[0]) => {
        const prompt = request.decoder_input_ids;
        if (request.max_new_tokens === 1) {
          const sure = certainty[request.inputs as number] ?? 0;
          const row = new Float32Array(PINNED_VOCABULARY).fill(Number.NEGATIVE_INFINITY);
          row[PINNED_TOKENS.lang_to_id["<|en|>"]] = Math.log(sure);
          row[0] = Math.log(1 - sure);
          let scores: NextTokenScores = [{ data: row }];
          for (const process of request.logits_processor) scores = process([prompt], scores);
          return sequences([...prompt, PINNED_TOKENS.lang_to_id["<|en|>"]]);
        }
        decoded.push({ prompt, returned: [], processors: request.logits_processor });
        return sequences([...prompt, 7]);
      },
    },
  });
  return { asr, decoded };
}

describe("the person's own words", () => {
  const language = [
    PINNED_TOKENS.decoder_start_token_id,
    PINNED_TOKENS.lang_to_id["<|en|>"],
    PINNED_TOKENS.task_to_id.transcribe,
  ];
  const run = (asr: Transcriber, words: string[], replace = false) =>
    createRecognizerHandler(async () => asr)({
      id: 1,
      type: "transcribe",
      audio: new Float32Array(16),
      words,
      replace,
    });

  it("are read before each window with speech in it, and never come back as heard", async () => {
    const whisper = windowedWhisper([SPOKEN, SILENT, SPOKEN]);
    await run(whisper.asr, ["Ballnconnect"]);
    const led = [START_OF_PREVIOUS, 1, 2, ...language];
    expect(whisper.decoded.map((window) => window.prompt)).toEqual([led, language, led]);
    for (const window of whisper.decoded) expect(window.returned).toEqual([...language, 7]);
  });

  it("stop a window repeating what it wrote, never the list or the prompt", async () => {
    const whisper = windowedWhisper([SPOKEN, SILENT]);
    await run(whisper.asr, ["Longname"]);
    const [led, plain] = whisper.decoded;
    expect(plain?.processors).toEqual([]);
    const ban = led?.processors[0];
    if (!ban || !led) throw new Error("the window led by the list has no repeat ban");
    // The six-token entry is in the prompt only: writing it once is allowed.
    const next = (written: number[]) => {
      const scores: NextTokenScores = [{ data: new Float32Array(PINNED_VOCABULARY) }];
      ban([[...led.prompt, ...written]], scores);
      return scores[0]?.data[36];
    };
    expect(next([31, 32, 33, 34, 35])).toBe(0);
    // Writing a six-token run a second time is banned at its sixth token.
    const written = [31, 32, 33, 34, 35, 36, 40, 31, 32, 33, 34, 35];
    expect(next(written)).toBe(Number.NEGATIVE_INFINITY);
  });

  it("leave a recording with no speech decoded as it is without them", async () => {
    const whisper = windowedWhisper([SILENT]);
    await run(whisper.asr, ["Ballnconnect"]);
    expect(whisper.decoded.map((window) => window.prompt)).toEqual([language]);
  });

  it("respell near misses only when the person asks, and leave the model's whole words", async () => {
    const whisper = () => windowedWhisper([SPOKEN], "Balne Connect said grace").asr;
    const words = ["Ballnconnect", "Grâce"];
    await expect(run(whisper(), words)).resolves.toMatchObject({
      text: "Balne Connect said grace",
    });
    await expect(run(whisper(), words, true)).resolves.toMatchObject({
      text: "Ballnconnect said grace",
    });
  });
});
