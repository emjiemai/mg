import { useEffect, useRef, useState } from 'react';
import { t } from './i18n.ts';
import { num, type Any } from './lib.ts';
import { Empty } from './ui.tsx';

// Checked for colour blindness and contrast on white. A shop keeps its colour whatever is filtered.
const HUES = ['#1a6dff', '#d9480f', '#0f8a5f', '#8b3fd1', '#b7791f', '#c2256e'];
export const shopColor = (boot: Any, id: string) => HUES[boot.all_shops.findIndex((s: Any) => s.id === id)] ?? '#7b8596';
export const Dot = ({ color }: { color: string }) => <i className="dot" style={{ background: color }} aria-hidden />;

export type Series = { id: string; name: string; color: string; values: number[] };
export type Kind = 'line' | 'bar' | 'pie';
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const label = (k: string) => (k.length === 10 ? k.slice(5).split('-').reverse().join('.') : k.length === 7 ? k.split('-').reverse().join('.') : k);
const short = (n: number) => { const a = Math.abs(n), f = (d: number, s: string) => `${Math.round((n / d) * 10) / 10}${s}`; return a >= 1e9 ? f(1e9, 'B') : a >= 1e6 ? f(1e6, 'M') : a >= 1e4 ? f(1e3, 'K') : num(n); };
/** A round step that gives about four grid lines. */
const step = (span: number) => { const raw = span / 4 || 1, p = 10 ** Math.floor(Math.log10(raw)); return Math.max(1, [1, 2, 5, 10].find((m) => m * p >= raw)! * p); };

export function Chart({ kind, keys, series, title }: { kind: Kind; keys: string[]; series: Series[]; title: string }) {
  const box = useRef<HTMLDivElement>(null), [w, setW] = useState(600), [on, setOn] = useState<number | null>(null);
  useEffect(() => { const o = new ResizeObserver((e) => setW(Math.max(240, e[0]!.contentRect.width))); o.observe(box.current!); return () => o.disconnect(); }, []);
  const all = series.flatMap((s) => s.values), some = all.some(Boolean);
  const H = 230, B = 24, R = 48, T = 10, plotW = w - R, plotH = H - B - T;
  const st = step(Math.max(0, ...all) - Math.min(0, ...all)), top = Math.ceil(Math.max(0, ...all) / st) * st || st, low = Math.floor(Math.min(0, ...all) / st) * st;
  const band = plotW / Math.max(1, keys.length), x = (i: number) => band * (i + 0.5), y = (v: number) => T + plotH * (1 - (v - low) / (top - low));
  const ticks = Array.from({ length: Math.round((top - low) / st) + 1 }, (_, i) => low + i * st), every = Math.max(1, Math.ceil(keys.length / Math.max(1, Math.floor(plotW / 58))));
  // The curve is flat at every point, so it never goes above or below the real values.
  const path = (v: number[]) => v.map((n, i) => (i ? `C${(x(i - 1) + x(i)) / 2},${y(v[i - 1]!)} ${(x(i - 1) + x(i)) / 2},${y(n)} ${x(i)},${y(n)}` : `M${x(0)},${y(n)}`)).join('');
  const thick = Math.min(24, (band * 0.72) / series.length - 2);
  const parts = series.map((s) => ({ ...s, v: Math.max(0, sum(s.values)) })), whole = sum(parts.map((p) => p.v)); let run = 0;
  return <div className="chart" ref={box}>
    {!some ? <Empty>{t('Nothing to show for this period')}</Empty> : kind === 'pie' ? <svg className="pie" viewBox="-60 -60 120 120" role="img" aria-label={`${title}: ${parts.map((p) => `${p.name} ${num(p.v)}`).join(', ')}`}>
      {parts.map((p) => { const len = whole ? (p.v / whole) * 100 : 0, from = run; run += len; return len > 0 && <circle key={p.id} r="42" fill="none" stroke={p.color} strokeWidth="20" pathLength="100" strokeDasharray={`${Math.max(0.4, len - (len < 100 ? 0.8 : 0))} 100`} strokeDashoffset={-from} transform="rotate(-90)"><title>{`${p.name}: ${num(p.v)} (${Math.round(len)}%)`}</title></circle>; })}
    </svg> : <>
      <svg width={w} height={H} role="img" aria-label={`${title}. ${series.map((s) => `${s.name}: ${num(sum(s.values))}`).join(', ')}`} onPointerMove={(e) => { const i = Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left) / band); setOn(i >= 0 && i < keys.length ? i : null); }} onPointerLeave={() => setOn(null)}>
        {ticks.map((v) => <g key={v}><line x1="0" x2={plotW} y1={y(v)} y2={y(v)} className={v ? 'grid-line' : 'zero-line'} /><text x={w} y={y(v) + 4} textAnchor="end">{short(v)}</text></g>)}
        {keys.map((k, i) => i % every === 0 && <text key={k} x={x(i)} y={H - 4} textAnchor={i === 0 && band < 40 ? 'start' : 'middle'}>{label(k)}</text>)}
        {on !== null && <line x1={x(on)} x2={x(on)} y1={T} y2={T + plotH} className="cross" />}
        {kind === 'line' ? series.map((s) => <g key={s.id}><path d={path(s.values)} fill="none" stroke={s.color} strokeWidth="2" strokeLinecap="round" />{(on !== null || keys.length === 1) && <circle cx={x(on ?? 0)} cy={y(s.values[on ?? 0]!)} r="4.5" fill={s.color} stroke="#fff" strokeWidth="2" />}</g>)
          : series.map((s, j) => s.values.map((v, i) => { const wide = Math.max(1.5, thick); return v ? <rect key={`${s.id}${i}`} x={x(i) + (j - series.length / 2) * (wide + 2) + 1} width={wide} y={Math.min(y(v), y(0))} height={Math.max(1, Math.abs(y(v) - y(0)))} rx={Math.min(4, wide / 2)} fill={s.color} /> : null; }))}
      </svg>
      {on !== null && <div className="tip" style={x(on) > w / 2 ? { right: w - x(on) + 10 } : { left: x(on) + 10 }}><b>{label(keys[on]!)}</b>{series.map((s) => <div key={s.id}><Dot color={s.color} /><span>{s.name}</span><b>{num(s.values[on])}</b></div>)}</div>}
    </>}
    <ul className="legend">{series.map((s) => <li key={s.id}><span><Dot color={s.color} />{s.name}</span><b>{num(sum(s.values))}</b></li>)}</ul>
  </div>;
}
