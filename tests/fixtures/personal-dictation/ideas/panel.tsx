import type { PanelProps } from "@infinitary/contracts";
import { Button, Input } from "@infinitary/ui";
import { useState } from "react";

/**
 * A person's own panel with one idea field and a button beside it, as a
 * to-do panel keeps them (tests/e2e/voice-panel-field.spec.ts): the
 * library's `Input`, its words held in the panel's own state, which the
 * panel also shows under it, so a journey reads what the panel heard and
 * not only what the field holds.
 */
export default function Panel({ id }: PanelProps) {
  const [idea, setIdea] = useState("");
  return (
    <div data-fixture={id}>
      <Input aria-label="Idea" value={idea} onChange={(event) => setIdea(event.target.value)} />
      <p data-fixture-idea style={{ margin: "var(--space-2) 0" }}>
        {idea}
      </p>
      <Button variant="secondary" size="sm">
        Add
      </Button>
    </div>
  );
}
