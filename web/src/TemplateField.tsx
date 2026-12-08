// A step's text field that suggests `{{…}}` placeholders while you type `{{` (#170). The pick goes through
// `onChange` like any other edit, so the editor's history records it and Undo takes it back.
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Flow } from "../../src/model/flow.ts";
import { insert, matching, openPlaceholder, suggestionsFor } from "./templates.ts";

type Props = {
  flow: Flow;
  nodeId: string;
  value: string;
  onChange: (value: string) => void;
  /** A command field: picks insert `{{x|sh}}`. */
  shell?: boolean;
  multiline?: boolean;
  rows?: number;
  className?: string;
  placeholder?: string;
  "aria-label"?: string;
};

type Field = HTMLInputElement | HTMLTextAreaElement;

export function TemplateField({ flow, nodeId, value, onChange, shell, multiline, rows, className, placeholder, ...aria }: Props) {
  const ref = useRef<Field>(null);
  const [open, setOpen] = useState<{ from: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const caretAfter = useRef<number | null>(null);
  const all = useMemo(() => suggestionsFor(flow, nodeId), [flow, nodeId]);
  const shown = open ? matching(all, open.query) : [];
  const listId = `template-suggestions-${nodeId}`;

  // After a pick, the new value renders first; then the caret goes after the inserted placeholder.
  useLayoutEffect(() => {
    if (caretAfter.current === null || !ref.current) return;
    ref.current.setSelectionRange(caretAfter.current, caretAfter.current);
    caretAfter.current = null;
  });

  const look = (el: Field) => {
    const next = el.selectionStart === el.selectionEnd ? openPlaceholder(el.value, el.selectionStart ?? 0) : null;
    if (next?.from !== open?.from || next?.query !== open?.query) setActive(0);
    setOpen(next);
  };

  const pick = (path: string) => {
    const el = ref.current;
    if (!el || !open) return;
    const done = insert(el.value, open.from, el.selectionStart ?? open.from, path, shell);
    caretAfter.current = done.caret;
    setOpen(null);
    onChange(done.text);
  };

  const onKeyDown = (e: React.KeyboardEvent<Field>) => {
    if (!open || !shown.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (i + (e.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length);
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      pick(shown[Math.min(active, shown.length - 1)].path);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setOpen(null);
    }
  };

  const common = {
    value,
    className,
    placeholder,
    ...aria,
    role: "combobox",
    "aria-autocomplete": "list" as const,
    "aria-expanded": shown.length > 0,
    "aria-controls": listId,
    "aria-activedescendant": shown.length ? `${listId}-${Math.min(active, shown.length - 1)}` : undefined,
    onChange: (e: React.ChangeEvent<Field>) => (onChange(e.target.value), look(e.target)),
    onKeyDown,
    onKeyUp: (e: React.KeyboardEvent<Field>) => (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") && look(e.currentTarget),
    onClick: (e: React.MouseEvent<Field>) => look(e.currentTarget),
    onBlur: () => setOpen(null),
  };

  return (
    <div className="template-field">
      {multiline ? <textarea ref={ref as React.Ref<HTMLTextAreaElement>} rows={rows} {...common} /> : <input ref={ref as React.Ref<HTMLInputElement>} {...common} />}
      {shown.length > 0 && (
        <ul className="template-suggestions" id={listId} role="listbox" aria-label="Placeholders">
          {shown.map((s, i) => (
            <li
              key={s.path}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={i === active ? "active" : undefined}
              // Keeps the field focused, so its blur doesn't close the list before the click lands.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(s.path)}
              onMouseEnter={() => setActive(i)}
            >
              <span className="mono">{`{{${s.path}${shell ? "|sh" : ""}}}`}</span>
              <span className="muted small">{s.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
