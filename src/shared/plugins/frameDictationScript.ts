import { DICTATION_SPACING } from "../dictation";

/**
 * Trusted bridge code for the dictation key's words in a frame's text field
 * (docs/composer.md, "Where the words go"), spliced into
 * `FRAME_BRIDGE_SCRIPT` (./frameScript.ts) with a message listener of its own.
 *
 * The host's `dictating` holds the text field focus rests on while the key
 * records into it: read-only, so typing waits, and marked
 * `data-inf-dictating`, which the panel stylesheet dims; `on: false` gives
 * it back. The host's `dictate` places words at the caret of the field held,
 * or of the text field focus rests on once the recording is over, by the
 * main message's spacing rule, puts the caret after them, and fires the
 * `input` a person's typing fires, so a body's own state hears the change.
 * It answers `dictated` with whether a field took them; the host gives words
 * no field took to the main message. An Escape in the held field abandons
 * the recording: the bridge keeps it from the body and posts
 * `dictation-escape`. None of this moves focus or presses anything.
 */
export const FRAME_DICTATION_SCRIPT = `  var DICTATION_OPENING = new RegExp(${JSON.stringify(DICTATION_SPACING.opening)});
  var DICTATION_CLOSING = new RegExp(${JSON.stringify(DICTATION_SPACING.closing)});
  // The text controls whose caret a script can read and move.
  var DICTATION_INPUTS = /^(text|search|url|tel)$/;
  var dictation = { field: null };
  function dictationTakes(node) {
    if (!node || node.nodeType !== 1 || node.disabled || node.readOnly) return false;
    if (node.tagName === "TEXTAREA") return true;
    return node.tagName === "INPUT" && DICTATION_INPUTS.test(node.type);
  }
  function dictationFieldInFocus() {
    var active = document.activeElement;
    while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
    return dictationTakes(active) ? active : null;
  }
  function dictationRelease() {
    var field = dictation.field;
    dictation.field = null;
    if (!field) return;
    field.readOnly = false;
    field.removeAttribute("data-inf-dictating");
  }
  function dictationHold(on) {
    dictationRelease();
    if (!on) return;
    var field = dictationFieldInFocus();
    if (!field) return;
    dictation.field = field;
    field.readOnly = true;
    field.setAttribute("data-inf-dictating", "");
  }
  function dictationPlace(words) {
    var spoken = words.trim();
    if (!spoken) return true;
    var field = dictation.field && dictation.field.isConnected ? dictation.field : dictationFieldInFocus();
    if (!field) return false;
    var value = field.value;
    var at = field.selectionStart === null ? value.length : Math.min(Math.max(0, field.selectionStart), value.length);
    var before = value.slice(0, at);
    var after = value.slice(at);
    var lead = before === "" || DICTATION_OPENING.test(before.slice(-1)) ? "" : " ";
    var trail = after !== "" && DICTATION_CLOSING.test(after.charAt(0)) ? "" : " ";
    var inserted = lead + spoken + trail;
    field.setRangeText(inserted, at, at, "end");
    field.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: inserted }));
    return true;
  }
  window.addEventListener("message", function (event) {
    if (event.source !== parent) return;
    var data = event.data;
    if (!data || data.fm !== VERSION || data.document !== documentId) return;
    if (data.type === "dictating") dictationHold(data.on === true);
    else if (data.type === "dictate" && typeof data.words === "string" && typeof data.seq === "number")
      post({ type: "dictated", seq: data.seq, placed: dictationPlace(data.words) });
  });
  // Ahead of the body's own keys, so an Escape that abandons reaches nothing else.
  listen.call(window, "keydown", function (event) {
    var field = dictation.field;
    if (!field || event.key !== "Escape" || !event.isTrusted || event.isComposing) return;
    if (event.composedPath().indexOf(field) < 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    post({ type: "dictation-escape" });
  }, true);
`;
