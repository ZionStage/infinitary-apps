import { DICTATION_SPACING } from "../dictation";

/**
 * Trusted bridge code for the dictation key's words in a frame's text field
 * (docs/composer.md, "Where the words go"), spliced into
 * `FRAME_BRIDGE_SCRIPT` (./frameScript.ts) with a message listener of its own.
 *
 * The typing report says beside its typing word whether focus rests on a
 * text field these words can go in (`dictationOffered`), and the host
 * offers the frame to the dictation key only then. The host's `dictating`
 * holds that field while the key records into it: read-only, so typing
 * waits, and marked `data-inf-dictating`, which the panel stylesheet dims;
 * `on: false` gives it back. The host's `dictate` places words at the caret
 * of the field the last recording held, even once focus moved on, by the
 * main message's spacing rule, puts the caret after them, and fires the
 * `input` a person's typing fires, so a body's own state hears the change;
 * only a held field that left the page gives way to the text field focus
 * rests on. It answers `dictated` with whether a field took them; the host
 * gives words no field took to the main message. In the held field Escape
 * abandons the recording and Enter sends nothing: the bridge keeps both from
 * the body, and posts `dictation-escape` for Escape. None of this moves
 * focus or presses anything.
 */
export const FRAME_DICTATION_SCRIPT = `  var DICTATION_OPENING = new RegExp(${JSON.stringify(DICTATION_SPACING.opening)});
  var DICTATION_CLOSING = new RegExp(${JSON.stringify(DICTATION_SPACING.closing)});
  // The text controls whose caret a script can read and move.
  var DICTATION_INPUTS = /^(text|search|url|tel)$/;
  // The field the last recording held, where its words go; held while it records.
  var dictation = { field: null, held: false };
  function dictationTakes(node) {
    if (!node || node.nodeType !== 1 || node.disabled || node.readOnly) return false;
    if (node.tagName === "TEXTAREA") return true;
    return node.tagName === "INPUT" && DICTATION_INPUTS.test(node.type);
  }
  function dictationActive() {
    var active = document.activeElement;
    while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
    return active;
  }
  function dictationFieldInFocus() {
    var active = dictationActive();
    return dictationTakes(active) ? active : null;
  }
  // The held field is read-only only by the bridge's own hold, so it still counts.
  function dictationOffered() {
    var active = dictationActive();
    return (dictation.held && active === dictation.field) || dictationTakes(active);
  }
  function dictationRelease() {
    var field = dictation.field;
    if (!field || !dictation.held) return;
    dictation.held = false;
    field.readOnly = false;
    field.removeAttribute("data-inf-dictating");
  }
  function dictationHold(on) {
    dictationRelease();
    if (!on) return;
    var field = dictationFieldInFocus();
    dictation.field = field;
    if (!field) return;
    dictation.held = true;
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
  // Ahead of the body's own keys, so an Escape that abandons, or an Enter
  // that would send the words typed before the recording, reaches nothing else.
  listen.call(window, "keydown", function (event) {
    var field = dictation.held ? dictation.field : null;
    if (!field || !event.isTrusted || event.isComposing) return;
    if (event.key !== "Escape" && event.key !== "Enter") return;
    if (event.composedPath().indexOf(field) < 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key === "Escape") post({ type: "dictation-escape" });
  }, true);
`;
