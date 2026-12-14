import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { DictationKey } from "@shared/dictation";
import { scratchDir } from "../helpers/scratchDirs";
import { DICTATION_KEY, holdPastTheHold, voiceSettled } from "./dictation";
import { panelBody, panelElement } from "./frames";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { seedPersonalWorkspace } from "./personalFixtures";
import { regionShot } from "./pictures";
import { promptInput } from "./prompt";
import { provideSpeech, waitForSpeechCapture } from "./speech";
import { focusOn, frameHoldsWindowFocus, pressKey, typeInto } from "./windowKeys";

/**
 * Intent: a person's own panel takes dictation, as a to-do panel's idea
 * field does: with focus in a text field inside a panel's frame, the
 * dictation key records into that field. The mark draws under the panel
 * while it records and the field turns read-only, the words land at the
 * field's caret by the spacing rule and reach the panel's own state, the
 * field keeps focus, and the main message stays as it was; Esc while the
 * field records abandons the recording and keeps its words. With focus on
 * anything else in the panel the key records nothing, as before
 * (docs/composer.md, "Where the words go").
 *
 * - Data: a seeded personal panel whose field is the library's `Input`
 *   beside a `Button` (tests/fixtures/personal-dictation/ideas), and a
 *   short draft typed into the field.
 * - Completion signal: the field's value, the panel's own echo of it, the
 *   mark under the panel (`data-dictation-mark`) and the main input's mode
 *   (`data-voice-input-mode`).
 * - Platform prerequisites: none beyond the hermetic launcher; the stand-in
 *   voice helper answers `voiceTranscript`, and `speech.ts` supplies PCM.
 *   The main process hears the dictation key from a stand-in for Electron's
 *   report of it (`sendDictationKey`).
 * - Shared resources: none. Voice stays in the serial desktop lane.
 */
const PANEL = "ideas";
const FIXTURE = join(process.cwd(), "tests", "fixtures", "personal-dictation", PANEL);
const TRANSCRIPT = "a garden on the roof";
const DRAFT = "Plant";

/** The key each dictation key reports, and the modifier it holds while down. */
const KEY_NAMES: Record<DictationKey, { key: string; modifier: "alt" | "meta" | "control" }> = {
  AltRight: { key: "Alt", modifier: "alt" },
  MetaRight: { key: "Meta", modifier: "meta" },
  ControlRight: { key: "Control", modifier: "control" },
};

/**
 * Sends the dictation key down or up as a person's keyboard does while a
 * panel's frame has focus: the main process hears it first
 * (`before-input-event`), then the frame. Neither way a journey presses a
 * key does both. Playwright's keyboard reaches the frame through the
 * debugger and skips the main process (`pressWindowKey`), and
 * `sendInputEvent` hands every key to the window's own page, which never
 * hears a key pressed in a frame of its own process. So the main process
 * hears the press as Electron reports one, then Playwright's keyboard
 * sends it to the frame.
 */
async function sendDictationKey(
  app: ElectronApplication,
  page: Page,
  type: "keyDown" | "keyUp",
): Promise<void> {
  const names = KEY_NAMES[DICTATION_KEY];
  const held = type === "keyDown";
  const input = {
    type,
    key: names.key,
    code: DICTATION_KEY,
    isAutoRepeat: false,
    isComposing: false,
    shift: false,
    alt: held && names.modifier === "alt",
    meta: held && names.modifier === "meta",
    control: held && names.modifier === "control",
    location: 2,
    modifiers: held ? [names.modifier] : [],
  };
  await app.evaluate(({ BrowserWindow }, input) => {
    const windows = BrowserWindow.getAllWindows();
    const contents = (
      windows.find((win) => win.webContents.getURL().startsWith("file:")) ?? windows[0]
    )?.webContents;
    if (!contents) throw new Error("App window missing");
    contents.emit("before-input-event", { preventDefault: () => {} }, input);
  }, input);
  if (held) await page.keyboard.down(DICTATION_KEY);
  else await page.keyboard.up(DICTATION_KEY);
}

test("the dictation key writes into a text field inside a person's own panel", async () => {
  const userDataDir = scratchDir("infinitary-voice-panel-field-");
  seedPersonalWorkspace(userDataDir, FIXTURE, PANEL);
  const a = await launchApp({ userDataDir, withMockProvider: true, voiceTranscript: TRANSCRIPT });
  try {
    const { app, page } = a;
    const evidenceDir = process.env.INFINITARY_TASK_EVIDENCE_DIR;
    if (evidenceDir) await resizeWindow(app, page, { width: 1280, height: 800 });
    await provideSpeech(page);
    await voiceSettled(page);
    const prompt = promptInput(page);
    const panel = page.locator(`[data-side-panel="${PANEL}"]`);
    const body = panelBody(page, PANEL);
    const field = body.getByRole("textbox", { name: "Idea", exact: true });
    const heard = body.locator("[data-fixture-idea]");
    const mark = panel.locator("[data-dictation-mark]");
    const mainInput = page.locator("[data-voice-input-shell]");

    await test.step("a hold in the panel's field writes at its caret", async () => {
      await focusOn(panelElement(page, PANEL));
      await focusOn(field);
      await frameHoldsWindowFocus(field);
      await typeInto(field, DRAFT);
      await expect(heard).toHaveText(DRAFT);
      await sendDictationKey(app, page, "keyDown");
      await expect(mark).toHaveAttribute("data-dictation-mark", "recording");
      await expect(field).not.toBeEditable();
      await expect(field).toHaveValue(DRAFT);
      await waitForSpeechCapture(page);
      if (evidenceDir) await regionShot(panel, join(evidenceDir, "panel-field-recording.png"));
      await holdPastTheHold(page);
      await sendDictationKey(app, page, "keyUp");
      const landed = `${DRAFT} ${TRANSCRIPT} `;
      await expect(field).toHaveValue(landed);
      await expect(heard).toHaveText(landed.trim());
      await expect(field).toBeFocused();
      await expect(field).toBeEditable();
      expect(await field.evaluate((el: HTMLInputElement) => el.selectionStart)).toBe(landed.length);
      await expect(mark).toHaveCount(0);
      await expect(prompt).toHaveValue("");
      if (evidenceDir) await regionShot(panel, join(evidenceDir, "panel-field-landed.png"));
    });

    await test.step("Esc while the panel's field records abandons it and keeps its words", async () => {
      const kept = await field.inputValue();
      await sendDictationKey(app, page, "keyDown");
      await sendDictationKey(app, page, "keyUp");
      await expect(mark).toHaveAttribute("data-dictation-mark", "recording");
      await waitForSpeechCapture(page);
      await pressKey(field, "Escape");
      await expect(mark).toHaveCount(0);
      await expect(field).toBeEditable();
      await expect(field).toHaveValue(kept);
      await expect(field).toBeFocused();
      await expect(prompt).toHaveValue("");
    });

    await test.step("a hold with focus on the panel's button records nothing", async () => {
      const kept = await field.inputValue();
      const add = body.getByRole("button", { name: "Add", exact: true });
      await focusOn(add);
      await frameHoldsWindowFocus(add);
      await sendDictationKey(app, page, "keyDown");
      await holdPastTheHold(page);
      await expect(page.locator("[data-dictation-mark]")).toHaveCount(0);
      await expect(mainInput).not.toHaveAttribute("data-voice-input-mode", "recording");
      await sendDictationKey(app, page, "keyUp");
      await expect(mainInput).not.toHaveAttribute("data-voice-input-mode", "recording");
      await expect(prompt).toHaveValue("");
      await expect(field).toHaveValue(kept);
    });
  } finally {
    await a.close();
  }
});
