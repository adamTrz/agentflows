// A step's text field that suggests `{{…}}` placeholders while you type `{{` (#170). The pick goes through
// `onChange` like any other edit, so the editor's history records it and Undo takes it back.
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Flow } from "../../src/model/flow.ts";
import { keyAction, matching, openPlaceholder, pickAt, placeholderText, suggestionsFor, type Filter, type OpenPlaceholder } from "./templates.ts";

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
  // Whether the arrows moved the highlight for this `{{`: then Enter and Tab pick even before anything is typed.
  const [moved, setMoved] = useState(false);
  // Where the `{{` closed with Esc starts: its list stays closed while you keep typing in it.
  const [dismissed, setDismissed] = useState<number | null>(null);
  const caretAfter = useRef<number | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const all = useMemo(() => suggestionsFor(flow, nodeId), [flow, nodeId]);
  const shown = typing && typing.from !== dismissed ? matching(all, typing.query) : [];
  const current = Math.min(active, shown.length - 1);
  const uid = useId();
  const listId = `template-suggestions-${uid}`;

  // After a pick, the new value renders first; then the caret goes after the inserted placeholder.
  useLayoutEffect(() => {
    if (caretAfter.current === null || !ref.current) return;
    ref.current.setSelectionRange(caretAfter.current, caretAfter.current);
    caretAfter.current = null;
  });

  // The list scrolls, so keep the highlighted row in view as the arrows move it.
  useLayoutEffect(() => {
    if (current >= 0) list.current?.children[current]?.scrollIntoView({ block: "nearest" });
  }, [current, shown.length]);

  const readCaret = (el: Field) => {
    const next = el.selectionStart === el.selectionEnd ? openPlaceholder(el.value, el.selectionStart ?? 0) : null;
    if (next?.from !== typing?.from || next?.query !== typing?.query) (setActive(0), setMoved(false));
    if (next?.from !== dismissed) setDismissed(null);
    setTyping(next);
  };

  // Reads the placeholder from the field as it is now, not from `typing`, which a caret move may have left behind.
  const pick = (path: string) => {
    const el = ref.current;
    if (!el) return;
    const inserted = pickAt(el.value, { start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0 }, path, filter);
    setTyping(null);
    if (!inserted) return;
    caretAfter.current = inserted.caret;
    onChange(inserted.text);
  };

  const onKeyDown = (e: React.KeyboardEvent<Field>) => {
    const action = keyAction(e, { query: typing?.query ?? "", shown: shown.length, moved });
    if (action === "none") return;
    e.preventDefault();
    if (action === "next" || action === "previous") {
      setActive((i) => (i + (action === "next" ? 1 : shown.length - 1)) % shown.length);
      setMoved(true);
    } else if (action === "pick") pick(shown[current].path);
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
    "aria-controls": shown.length ? listId : undefined,
    "aria-activedescendant": shown.length ? `${listId}-${current}` : undefined,
    onChange: (e: React.ChangeEvent<Field>) => (onChange(e.target.value), readCaret(e.target)),
    onKeyDown,
    // Fires on every caret move (keys, clicks, PageDown, drag), so `typing` follows the caret.
    onSelect: (e: React.SyntheticEvent<Field>) => readCaret(e.currentTarget),
    onBlur: () => (setTyping(null), setDismissed(null)),
  };

  return (
    <div className="template-field">
      {multiline ? <textarea ref={ref as React.Ref<HTMLTextAreaElement>} rows={rows} {...fieldProps} /> : <input ref={ref as React.Ref<HTMLInputElement>} {...fieldProps} />}
      {shown.length > 0 && (
        <ul ref={list} className="template-suggestions" id={listId} role="listbox" aria-label="Placeholders">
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
