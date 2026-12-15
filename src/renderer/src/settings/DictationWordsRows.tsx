import { dictationVocabulary } from "@shared/dictation";
import * as m from "@shared/i18n/messages.generated";
import { parseWordList, type Vocabulary, wordListTooLong } from "@shared/wordList";
import { useEffect, useRef, useState } from "react";
import { useShellStore } from "../app/store";
import { Switch } from "../design";
import { SettingRow } from "./settingRows";
import { useSettingSave } from "./useSettingSave";

/** Settings → General, under Dictation: the person's own words, and whether near misses are rewritten. */
export function DictationWordsRows() {
  const dictation = useShellStore((s) => s.dictation);
  const { words, replace } = dictation
    ? dictationVocabulary(dictation)
    : { words: [], replace: false };
  const saved = words.join("\n");
  // What the field holds while it differs from the saved list; null shows the list.
  const [typed, setTyped] = useState<string | null>(null);
  const list = useSettingSave(readDictation);
  const replacing = useSettingSave(readDictation);

  const keep = () => {
    if (typed === null) return;
    // A list past the limit stays as typed, so the words left out are still there to trim.
    if (!wordListTooLong(typed)) setTyped(null);
    const next = parseWordList(typed);
    if (next.join("\n") !== saved) void list.save(() => writeVocabulary({ words: next }));
  };
  // Closing Settings from the field takes it off the page without a blur.
  const latest = useRef(typed);
  latest.current = typed;
  useEffect(
    () => () => {
      if (latest.current !== null)
        void writeVocabulary({ words: parseWordList(latest.current) }).catch(() => {});
    },
    [],
  );

  return (
    <>
      <SettingRow
        id="dictation-words"
        title={m.settingsGeneralDictationWords()}
        error={list.error}
        description={m.settingsGeneralDictationWordsDescription()}
        detail={
          typed !== null &&
          wordListTooLong(typed) && (
            <div role="status" style={{ fontSize: "var(--text-sm)", color: "var(--warn)" }}>
              {m.settingsGeneralDictationWordsTooLong({ count: parseWordList(typed).length })}
            </div>
          )
        }
        below={
          <textarea
            aria-label={m.settingsGeneralDictationWords()}
            value={typed ?? saved}
            disabled={!dictation}
            onChange={(event) => setTyped(event.target.value)}
            onBlur={keep}
            rows={4}
            spellCheck={false}
            style={{
              width: "100%",
              marginTop: "var(--space-3)",
              fontFamily: "var(--font-ui)",
              fontSize: "var(--text-base)",
              color: "var(--fg-1)",
              background: "var(--surface-input)",
              border: "1px solid var(--line-1)",
              borderRadius: "var(--radius-m)",
              padding: "9px 14px",
              resize: "vertical",
            }}
          />
        }
        control={null}
      />
      <SettingRow
        id="dictation-replace"
        title={m.settingsGeneralDictationReplace()}
        error={replacing.error}
        description={m.settingsGeneralDictationReplaceDescription()}
        control={
          <Switch
            aria-label={m.settingsGeneralDictationReplace()}
            checked={replace}
            disabled={!dictation || replacing.saving}
            onChange={(next) => void replacing.save(() => writeVocabulary({ replace: next }))}
          />
        }
      />
    </>
  );
}

async function readDictation() {
  const saved = await window.infinitary.settings.getDictation();
  useShellStore.getState().applyDictation(saved);
  return saved;
}

/** Saves one of the two over the latest saved choice, so neither row undoes the other. */
async function writeVocabulary(change: Partial<Vocabulary>) {
  const current = await window.infinitary.settings.getDictation();
  const saved = await window.infinitary.settings.setDictation({ ...current, ...change });
  useShellStore.getState().applyDictation(saved);
  return saved;
}
