import { useEffect, useMemo } from "react";
import { useShellStore } from "../../app/store";
import { frameTakesDictation } from "../../app/typingMarkState";
import { type DictationField, offerDictationField } from "../../voice/dictationFields";
import { controllerOf, giveFocusBack } from "./frameFocus";

/** A frame's text field as the dictation key writes into it, as it reads its own recording. */
export type FrameDictation = {
  /** The field as the voice store holds it, for the voice lines drawn under the frame. */
  field: DictationField;
  recording: boolean;
  transcribing: boolean;
  /** An Escape in the field the frame holds abandons its recording. */
  escape: () => void;
  /** The mark's abandon: the recording goes, and focus goes back into the frame. */
  abandon: () => void;
  /** The mark's accept: the words come back into the field, which takes focus again. */
  accept: () => void;
};

/**
 * Offers the text field focus rests on in a frame to the dictation key
 * while the frame is on the page (docs/composer.md, "Where the words go"):
 * the frame takes a press of the key while it holds the window's focus and
 * its document says that focus is on a text field the words can go in. The
 * frame's bridge holds the field while it records and places the words at
 * its caret; words its document had no field for land in the main message.
 */
export function useFrameDictation(frame: () => HTMLIFrameElement | null): FrameDictation {
  const field = useMemo<DictationField>(
    () => ({
      element: () => {
        const own = frame();
        return own && frameTakesDictation(own) ? own : null;
      },
      insert: (words) => {
        const own = frame();
        const controller = own && controllerOf(own);
        return controller ? controller.dictate(words) : Promise.resolve(false);
      },
    }),
    [frame],
  );
  useEffect(() => {
    const withdraw = offerDictationField(field);
    return () => {
      withdraw();
      useShellStore.getState().dropVoiceField(field);
    };
  }, [field]);
  const recording = useShellStore((s) => s.recording && s.voiceField === field);
  const transcribing = useShellStore((s) => s.transcribing && s.voiceField === field);
  useEffect(() => {
    const own = frame();
    if (own) controllerOf(own)?.setDictating(recording);
  }, [frame, recording]);
  return useMemo(
    () => ({
      field,
      recording,
      transcribing,
      escape: () => {
        const s = useShellStore.getState();
        if (s.recording && s.voiceField === field) s.abandonRecording();
      },
      abandon: () => {
        useShellStore.getState().abandonRecording();
        giveFocusBack(frame());
      },
      accept: () => {
        useShellStore.getState().acceptRecording();
        giveFocusBack(frame());
      },
    }),
    [field, recording, transcribing, frame],
  );
}
