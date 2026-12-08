// A step's text field that suggests `{{…}}` placeholders while you type `{{` (#170). The pick goes through
// `onChange` like any other edit, so the editor's history records it and Undo takes it back.
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Flow } from "../../src/model/flow.ts";
import { insert, keyAction, matching, openPlaceholder, placeholderText, suggestionsFor, type Filter, type OpenPlaceholder } from "./templates.ts";

type Props = {
  flow: Flow;
  nodeId: string;
  value: string;
  onChange: (value: string) => void;
  /** How a pick is written: `sh` in a command, `raw` in a working folder. */
  filter?: Filter;
  multiline?: boolean;
  rows?: number;
  className?: string;
  placeholder?: string;
  /** The field's name; set it, since the suggestion list sits inside the Field's label and would join a name taken from it. */
  "aria-label": string;
};

type Field = HTMLInputElement | HTMLTextAreaElement;

export function TemplateField({ flow, nodeId, value, onChange, filter, multiline, rows, className, placeholder, ...aria }: Props) {
  const ref = useRef<Field>(null);
  const [typing, setTyping] = useState<OpenPlaceholder | null>(null);
  const [active, setActive] = useState(0);
  // Where the `{{` closed with Esc starts: its list stays closed while you keep typing in it.
  const [dismissed, setDismissed] = useState<number | null>(null);
  const caretAfter = useRef<number | null>(null);
  const all = useMemo(() => suggestionsFor(flow, nodeId), [flow, nodeId]);
  const shown = typing && typing.from !== dismissed ? matching(all, typing.query) : [];
  const current = Math.min(active, shown.length - 1);
  const listId = `template-suggestions-${nodeId}`;

  // After a pick, the new value renders first; then the caret goes after the inserted placeholder.
  useLayoutEffect(() => {
    if (caretAfter.current === null || !ref.current) return;
    ref.current.setSelectionRange(caretAfter.current, caretAfter.current);
    caretAfter.current = null;
  });

  const readCaret = (el: Field) => {
    const next = el.selectionStart === el.selectionEnd ? openPlaceholder(el.value, el.selectionStart ?? 0) : null;
    if (next?.from !== typing?.from || next?.query !== typing?.query) setActive(0);
    if (next?.from !== dismissed) setDismissed(null);
    setTyping(next);
  };

  const pick = (path: string) => {
    const el = ref.current;
    if (!el || !typing) return;
    const inserted = insert(el.value, { from: typing.from, caret: el.selectionStart ?? typing.from }, path, filter);
    caretAfter.current = inserted.caret;
    setTyping(null);
    onChange(inserted.text);
  };

  const onKeyDown = (e: React.KeyboardEvent<Field>) => {
    const action = keyAction(e, { query: typing?.query ?? "", shown: shown.length });
    if (action === "none") return;
    e.preventDefault();
    if (action === "next" || action === "previous") setActive((i) => (i + (action === "next" ? 1 : shown.length - 1)) % shown.length);
    else if (action === "pick") pick(shown[current].path);
    else {
      e.stopPropagation();
      setDismissed(typing?.from ?? null);
    }
  };

  const fieldProps = {
    value,
    className,
    placeholder,
    ...aria,
    role: "combobox",
    "aria-autocomplete": "list" as const,
    "aria-expanded": shown.length > 0,
    "aria-controls": listId,
    "aria-activedescendant": shown.length ? `${listId}-${current}` : undefined,
    onChange: (e: React.ChangeEvent<Field>) => (onChange(e.target.value), readCaret(e.target)),
    onKeyDown,
    onKeyUp: (e: React.KeyboardEvent<Field>) => (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") && readCaret(e.currentTarget),
    onClick: (e: React.MouseEvent<Field>) => readCaret(e.currentTarget),
    onBlur: () => (setTyping(null), setDismissed(null)),
  };

  return (
    <div className="template-field">
      {multiline ? <textarea ref={ref as React.Ref<HTMLTextAreaElement>} rows={rows} {...fieldProps} /> : <input ref={ref as React.Ref<HTMLInputElement>} {...fieldProps} />}
      {shown.length > 0 && (
        <ul className="template-suggestions" id={listId} role="listbox" aria-label="Placeholders">
          {shown.map((s, i) => (
            <li
              key={s.path}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === current}
              className={i === current ? "active" : undefined}
              // Keeps the field focused, so its blur doesn't close the list before the click lands.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(s.path)}
              onMouseEnter={() => setActive(i)}
            >
              <span className="mono">{placeholderText(s.path, filter)}</span>
              <span className="muted small">{s.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
