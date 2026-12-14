import { FRAME_BRIDGE_VERSION } from "@shared/plugins/bridge";
import { frameCsp } from "@shared/plugins/containment";
import { buildFrameDocument } from "@shared/plugins/frameDocument";
import { expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { panelStylesheet } from "../../src/renderer/src/plugins/frames/frameStylesheet";

/**
 * The dictation key writes into a text field inside a panel's frame (docs/
 * composer.md, "Where the words go"), through the real bridge script and the
 * real panel stylesheet in a sandboxed frame as the window draws it; the test
 * plays the host the way FrameController does. While the key records, the
 * field focus rests on keeps its words on screen, read-only and dimmed; the
 * words land at its caret by the main message's spacing rule, even once focus
 * moved on, and the body hears them as typing; the frame says a text field
 * takes the words only while focus rests on one, and a document with no text
 * field in focus places nothing; Escape and Enter in the field reach nothing
 * in the body, and Escape abandons the recording.
 */

const FRAME = "ideas-panel";
const TITLE = "Ideas";

const BODY = `
  <input id="idea" type="text" aria-label="Idea">
  <input id="kept" type="text" aria-label="Kept idea" readonly value="Compost">
  <input id="secret" type="password" aria-label="Secret">
  <select id="kind" aria-label="Kind"><option>Garden</option><option>Kitchen</option></select>
  <button id="add" type="button">Add</button>`;

/** The body's own script: what its field's input events said, and the Escapes and Enters it heard. */
const SCRIPT = `window.heard = { inputs: [], escapes: 0, enters: 0 };
document.getElementById("idea").addEventListener("input", function (event) {
  window.heard.inputs.push(event.target.value);
});
document.addEventListener("keydown", function (event) {
  if (event.key === "Escape") window.heard.escapes += 1;
  if (event.key === "Enter") window.heard.enters += 1;
});`;

type Heard = {
  type: string;
  seq?: number;
  placed?: boolean;
  token?: number;
  typing?: boolean;
  dictation?: boolean;
};
type BodyHeard = { inputs: string[]; escapes: number; enters: number };
type Field = {
  value: string;
  caret: number | null;
  readOnly: boolean;
  dictating: boolean;
  opacity: string;
};

async function scriptHash(script: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script));
  return `sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`;
}

function inFrame<T, A>(read: (argument: A) => T, argument: A): Promise<Awaited<T>> {
  return commands.evaluateInFrame(FRAME, read.toString(), argument) as Promise<Awaited<T>>;
}

const bodyHeard = () => inFrame(() => (window as unknown as { heard: BodyHeard }).heard, null);

const field = (id: string) =>
  inFrame((which: string): Field => {
    const input = document.getElementById(which) as HTMLInputElement;
    return {
      value: input.value,
      caret: input.selectionStart,
      readOnly: input.readOnly,
      dictating: input.hasAttribute("data-inf-dictating"),
      opacity: getComputedStyle(input).opacity,
    };
  }, id);

/** The caret put where a person's arrow keys would leave it. */
const caretAt = (at: number) =>
  inFrame((place: number) => {
    (document.getElementById("idea") as HTMLInputElement).setSelectionRange(place, place);
  }, at);

/** A panel's body, born and told to draw, with what the host heard from it. */
async function mounted(): Promise<{ heard: Heard[]; post: (message: object) => void }> {
  const heard: Heard[] = [];
  const frame = document.createElement("iframe");
  frame.name = FRAME;
  frame.title = TITLE;
  frame.setAttribute("sandbox", "allow-scripts");
  frame.style.cssText = "width:320px;height:200px;border:0";
  let documentId: unknown;
  const post = (message: object) =>
    frame.contentWindow?.postMessage(
      { fm: FRAME_BRIDGE_VERSION, document: documentId, ...message },
      "*",
    );
  addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow) return;
    const data = event.data as Heard & { document?: unknown };
    heard.push(data);
    if (data.type === "ready") {
      documentId = data.document;
      post({ type: "initialize" });
    }
  });
  frame.srcdoc = buildFrameDocument({
    csp: frameCsp([await scriptHash(SCRIPT)]),
    theme: "dark",
    style: panelStylesheet(true),
    html: BODY,
    script: SCRIPT,
  });
  document.body.replaceChildren(frame);
  await expect.poll(() => heard.some((message) => message.type === "ready")).toBe(true);
  await expect.poll(() => inFrame(() => "heard" in window, null)).toBe(true);
  return { heard, post };
}

/** Every message the host sent so far was heard: the frame answers a ping only after them. */
async function caughtUp(heard: Heard[], post: (message: object) => void): Promise<void> {
  const seq = Math.random();
  post({ type: "ping", seq });
  await expect
    .poll(() => heard.some((message) => message.type === "pong" && message.seq === seq))
    .toBe(true);
}

/** The document's answer to the host's `dictate` of that number. */
async function dictated(heard: Heard[], seq: number): Promise<boolean | undefined> {
  await expect
    .poll(() => heard.some((message) => message.type === "dictated" && message.seq === seq))
    .toBe(true);
  return heard.find((message) => message.type === "dictated" && message.seq === seq)?.placed;
}

test("the words land at the field's caret by the main message's spacing while it records read-only, and the field is the body's again after", async () => {
  const { heard, post } = await mounted();
  await commands.clickInFrame(TITLE, "#idea", { x: 0.5, y: 0.5 });
  await userEvent.keyboard("Plant roses");
  await caretAt("Plant".length);

  post({ type: "dictating", on: true });
  await caughtUp(heard, post);
  expect(await field("idea")).toMatchObject({ readOnly: true, dictating: true, opacity: "0.55" });
  await userEvent.keyboard("x");
  expect((await field("idea")).value).toBe("Plant roses");

  post({ type: "dictate", seq: 1, words: " a garden on the " });
  expect(await dictated(heard, 1)).toBe(true);
  expect(await field("idea")).toMatchObject({
    value: "Plant a garden on the roses",
    caret: "Plant a garden on the".length,
  });
  expect((await bodyHeard()).inputs.at(-1)).toBe("Plant a garden on the roses");

  post({ type: "dictating", on: false });
  await caughtUp(heard, post);
  expect(await field("idea")).toMatchObject({ readOnly: false, dictating: false, opacity: "1" });

  // Words that come back once the recording is over land at the field's caret as it is then.
  await caretAt("Plant a garden on the roses".length);
  await userEvent.keyboard(".");
  await caretAt("Plant a garden on the roses".length);
  post({ type: "dictate", seq: 2, words: "by the shed" });
  expect(await dictated(heard, 2)).toBe(true);
  expect(await field("idea")).toMatchObject({
    value: "Plant a garden on the roses by the shed.",
    caret: "Plant a garden on the roses by the shed".length,
  });
});

test("a document with no text field in focus, or only one the body made read-only, places nothing", async () => {
  const { heard, post } = await mounted();
  await commands.clickInFrame(TITLE, "#add", { x: 0.5, y: 0.5 });
  post({ type: "dictating", on: true });
  post({ type: "dictate", seq: 1, words: "a garden on the roof" });
  expect(await dictated(heard, 1)).toBe(false);
  post({ type: "dictating", on: false });

  await commands.clickInFrame(TITLE, "#kept", { x: 0.5, y: 0.5 });
  post({ type: "dictating", on: true });
  post({ type: "dictate", seq: 2, words: "a garden on the roof" });
  expect(await dictated(heard, 2)).toBe(false);
  post({ type: "dictating", on: false });
  await caughtUp(heard, post);
  expect(await field("kept")).toMatchObject({ value: "Compost", readOnly: true, dictating: false });
  expect(await field("idea")).toMatchObject({ value: "", dictating: false });
});

test("the words come back to the field the recording held, even once focus moved on", async () => {
  const { heard, post } = await mounted();
  await commands.clickInFrame(TITLE, "#idea", { x: 0.5, y: 0.5 });
  await userEvent.keyboard("Plant");
  post({ type: "dictating", on: true });
  post({ type: "dictating", on: false });
  await caughtUp(heard, post);
  await commands.clickInFrame(TITLE, "#add", { x: 0.5, y: 0.5 });

  post({ type: "dictate", seq: 1, words: "a garden on the roof" });
  expect(await dictated(heard, 1)).toBe(true);
  expect((await field("idea")).value).toBe("Plant a garden on the roof ");
  expect((await bodyHeard()).inputs.at(-1)).toBe("Plant a garden on the roof ");
  expect(await inFrame(() => document.activeElement?.id, null)).toBe("add");
});

test("the frame says a text field takes the words only while focus rests on one, the field it holds included", async () => {
  const { heard, post } = await mounted();
  /** The frame's newest typing report once focus rests on the control. */
  const reportOn = async (id: string) => {
    const before = heard.length;
    await commands.clickInFrame(TITLE, `#${id}`, { x: 0.5, y: 0.5 });
    await expect
      .poll(() => heard.slice(before).some((message) => message.type === "typing"))
      .toBe(true);
    const report = heard.filter((message) => message.type === "typing").at(-1);
    return { typing: report?.typing, dictation: report?.dictation };
  };

  expect(await reportOn("idea")).toEqual({ typing: true, dictation: true });
  expect(await reportOn("secret")).toEqual({ typing: true, dictation: false });
  expect(await reportOn("kind")).toEqual({ typing: true, dictation: false });
  expect(await reportOn("kept")).toEqual({ typing: true, dictation: false });
  expect(await reportOn("add")).toEqual({ typing: false, dictation: false });

  // The field read-only only by the bridge's own hold still takes the next press.
  await commands.clickInFrame(TITLE, "#idea", { x: 0.5, y: 0.5 });
  post({ type: "dictating", on: true });
  await caughtUp(heard, post);
  await reportOn("add");
  expect(await reportOn("idea")).toEqual({ typing: true, dictation: true });
  post({ type: "dictating", on: false });

  await commands.clickInFrame(TITLE, "#secret", { x: 0.5, y: 0.5 });
  await userEvent.keyboard("hunter");
  post({ type: "dictating", on: true });
  post({ type: "dictate", seq: 1, words: "a garden on the roof" });
  expect(await dictated(heard, 1)).toBe(false);
  post({ type: "dictating", on: false });
  await caughtUp(heard, post);
  expect(await field("secret")).toMatchObject({
    value: "hunter",
    readOnly: false,
    dictating: false,
  });
});

test("an Escape in the field that records goes to the host alone, and to the body once it stopped", async () => {
  const { heard, post } = await mounted();
  await commands.clickInFrame(TITLE, "#idea", { x: 0.5, y: 0.5 });
  await userEvent.keyboard("Plant");
  post({ type: "dictating", on: true });
  await caughtUp(heard, post);

  // A script's own Escape is not the person's.
  await inFrame(() => {
    document
      .getElementById("idea")
      ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  }, null);
  await userEvent.keyboard("{Escape}");
  await caughtUp(heard, post);
  expect(heard.filter((message) => message.type === "dictation-escape")).toHaveLength(1);
  expect((await bodyHeard()).escapes).toBe(1);
  expect((await field("idea")).value).toBe("Plant");

  post({ type: "dictating", on: false });
  await caughtUp(heard, post);
  await userEvent.keyboard("{Escape}");
  await expect.poll(async () => (await bodyHeard()).escapes).toBe(2);
  expect(heard.filter((message) => message.type === "dictation-escape")).toHaveLength(1);
});

test("Enter in the field that records sends nothing, and reaches the body once it stopped", async () => {
  const { heard, post } = await mounted();
  await commands.clickInFrame(TITLE, "#idea", { x: 0.5, y: 0.5 });
  await userEvent.keyboard("Plant");
  post({ type: "dictating", on: true });
  await caughtUp(heard, post);

  await userEvent.keyboard("{Enter}");
  await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  await caughtUp(heard, post);
  expect((await bodyHeard()).enters).toBe(0);
  expect(heard.filter((message) => message.type === "dictation-escape")).toHaveLength(0);
  expect((await field("idea")).value).toBe("Plant");

  post({ type: "dictating", on: false });
  await caughtUp(heard, post);
  await userEvent.keyboard("{Enter}");
  await expect.poll(async () => (await bodyHeard()).enters).toBe(1);
});
