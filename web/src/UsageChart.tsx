// The Usage page's chart (#430): one stacked bar per day, week or month, split by agent or model. A bar's hover shows
// its numbers; a click picks the bucket, and the page then lists only that bucket's runs. The bars are one tab stop:
// the arrow keys, Home and End move between them, and Enter or Space picks one.
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { UsageHistory } from "../../src/runs/usage-history.ts";
import { costLabel } from "./transcript.ts";
import { tokens } from "./run-cost.ts";
import { bucketLabel, chartCurrency, METRIC_LABEL, niceMax, OTHER, RUNS_SERIES, seriesOf, stackOf, totalCost, type Metric, type Split } from "./usage-history.ts";

const H = 220;
const PAD = { top: 8, right: 8, bottom: 22, left: 48 };
const GAP = 2;

/** The series' colour: its slot in the fixed categorical order; "Other" is grey. */
export const seriesColor = (series: string[], key: string) => (key === OTHER ? "var(--series-other)" : `var(--series-${series.indexOf(key) + 1})`);

/** A bar segment whose top corners are rounded (the data end); the base sits square on the one below or the axis. */
function topRounded(x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

export function UsageChart({ history, split, metric, picked, onPick }: { history: UsageHistory; split: Split; metric: Metric; picked: string | null; onPick: (key: string | null) => void }) {
  const [hover, setHover] = useState<string | null>(null);
  // The bar that holds the chart's one tab stop: the last one moved to, else the picked one, else the newest.
  const [current, setCurrent] = useState<string | null>(null);
  const hits = useRef(new Map<string, SVGRectElement>());
  // Drawn at the box's own width, so text keeps its size and the bars fill the row.
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(720);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const seen = new ResizeObserver(([e]) => setW(Math.max(320, Math.round(e.contentRect.width))));
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  const series = metric === "runs" ? [RUNS_SERIES] : seriesOf(history, split);
  const currency = chartCurrency(history);
  // No reported cost in the range: the axis gets no numbers, since $0 would read as a price.
  const noCost = metric === "cost" && !history.costs.length;
  const leftOut = metric === "cost" ? history.costs.filter((c) => c.currency !== currency).map((c) => c.currency) : [];
  const stacks = history.buckets.map((b) => ({ b, parts: stackOf(b, split, series, metric, currency) }));
  const top = niceMax(Math.max(0, ...stacks.map((s) => s.parts.reduce((n, p) => n + p.value, 0))));
  const fmt = (v: number) => (metric === "tokens" ? tokens(v) : metric === "cost" ? costLabel({ amount: v, currency }) : String(Math.round(v * 10) / 10));
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const slot = plotW / Math.max(1, stacks.length);
  // Never wider than its slot, so a long range by day packs its bars without overlap.
  const barW = Math.max(Math.min(1, slot), Math.min(28, slot - 4, slot * 0.8));
  const y = (v: number) => PAD.top + plotH - (v / top) * plotH;
  const every = Math.ceil(stacks.length / 8);
  const shown = hover ? stacks.find((s) => s.b.key === hover) : null;
  const keys = stacks.map((s) => s.b.key);
  const stop = [current, picked].find((k) => k && keys.includes(k)) ?? keys.at(-1);
  const move = (e: KeyboardEvent, i: number) => {
    const to = { ArrowLeft: i - 1, ArrowDown: i - 1, ArrowRight: i + 1, ArrowUp: i + 1, Home: 0, End: keys.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const key = keys[Math.max(0, Math.min(keys.length - 1, to))];
    setCurrent(key);
    hits.current.get(key)?.focus();
  };
  return (
    <div className="usage-chart">
      {series.length > 1 && (
        <ul className="legend small">
          {series.map((k) => (
            <li key={k}>
              <span className="swatch" style={{ background: seriesColor(series, k) }} />
              {k}
            </li>
          ))}
        </ul>
      )}
      <div className="chart-box" ref={box}>
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="group" aria-label={`${METRIC_LABEL[metric]} by ${history.unit}${metric === "runs" ? "" : `, split by ${split}`}: arrow keys move between bars, Enter lists a bar's runs`}>
          {[0, 0.5, 1].map((f) => (
            <g key={f}>
              <line className="grid" x1={PAD.left} x2={W - PAD.right} y1={y(top * f)} y2={y(top * f)} />
              <text className="axis" x={PAD.left - 6} y={y(top * f) + 4} textAnchor="end">
                {noCost ? "" : fmt(top * f)}
              </text>
            </g>
          ))}
          {stacks.map(({ b, parts }, i) => {
            const x = PAD.left + i * slot + (slot - barW) / 2;
            let base = 0;
            const drawn = parts.filter((p) => p.value > 0);
            return (
              <g key={b.key} className={picked && picked !== b.key ? "faded" : undefined}>
                {drawn.map((p, j) => {
                  const y0 = y(base);
                  base += p.value;
                  const y1 = y(base);
                  const h = Math.max(0, y0 - y1 - (j ? GAP : 0));
                  return j === drawn.length - 1 ? <path key={p.key} d={topRounded(x, y1, barW, h, 4)} fill={seriesColor(series, p.key)} /> : <rect key={p.key} x={x} y={y1} width={barW} height={h} fill={seriesColor(series, p.key)} />;
                })}
                {i % every === 0 && (
                  <text className="axis" x={x + barW / 2} y={H - 6} textAnchor="middle">
                    {bucketLabel(b, history.unit)}
                  </text>
                )}
                <rect
                  ref={(el) => void (el ? hits.current.set(b.key, el) : hits.current.delete(b.key))}
                  className="hit"
                  x={PAD.left + i * slot}
                  y={PAD.top}
                  width={slot}
                  height={plotH}
                  tabIndex={b.key === stop ? 0 : -1}
                  role="button"
                  aria-pressed={picked === b.key}
                  aria-label={`${bucketLabel(b, history.unit, true)}: ${b.runs} run${b.runs === 1 ? "" : "s"}${picked === b.key ? ", its runs are listed; press to list every run" : ", press to list its runs"}`}
                  onMouseEnter={() => setHover(b.key)}
                  onMouseLeave={() => setHover(null)}
                  onFocus={() => (setHover(b.key), setCurrent(b.key))}
                  onBlur={() => setHover(null)}
                  onClick={() => onPick(picked === b.key ? null : b.key)}
                  onKeyDown={(e) => (e.key === "Enter" || e.key === " " ? (e.preventDefault(), onPick(picked === b.key ? null : b.key)) : move(e, i))}
                />
              </g>
            );
          })}
          <line className="baseline" x1={PAD.left} x2={W - PAD.right} y1={y(0)} y2={y(0)} />
        </svg>
        {shown && (
          <div className="chart-tip small" style={{ left: `${((PAD.left + stacks.indexOf(shown) * slot + slot / 2) / W) * 100}%` }}>
            <strong>{bucketLabel(shown.b, history.unit, true)}</strong>
            <div>
              {shown.b.runs} run{shown.b.runs === 1 ? "" : "s"} · {tokens(shown.b.inputTokens + shown.b.outputTokens)} tokens{totalCost(shown.b) ? ` · ${totalCost(shown.b)}` : ""}
            </div>
            {shown.parts
              .filter((p) => p.value > 0)
              .map((p) => (
                <div key={p.key}>
                  <span className="swatch" style={{ background: seriesColor(series, p.key) }} /> {p.key}: {fmt(p.value)}
                </div>
              ))}
            <div className="muted">{picked === shown.b.key ? "Click to show every run" : "Click to list its runs"}</div>
          </div>
        )}
      </div>
      {metric === "cost" && (
        <p className="muted small">
          {noCost
            ? "No run in this range reported a price, so there is no cost to draw. Flows never estimates one."
            : `Cost only as the agents reported it, in ${currency}; runs with no price add nothing here.${leftOut.length ? ` Costs in ${leftOut.join(", ")} are left out of the chart; the totals above include them.` : ""}`}
        </p>
      )}
    </div>
  );
}
