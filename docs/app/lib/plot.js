/* A chart from a table: CSV text in, one SVG out, with the numbers behind it and a legend that says what was
   drawn. Pure functions, no libraries, the same result in the page and in the MCP server.

   It draws the four charts a bench experiment needs most: points (every value, the mean, an error bar), bars,
   lines over time or dose, and a scatter. It runs no statistical test. Anything else is a job for a script in
   3-code/. */

import { ElnError } from './schema.js';
import { esc, stripBom } from './text.js';

export const PLOT_KINDS = ['points', 'bars', 'line', 'scatter'];
export const ERROR_BARS = ['sd', 'sem', 'ci95', 'none'];
/* Three colours that stay apart for colour-blind readers in every pair, each at least 3:1 on white. Groups also
   differ in marker shape, so colour is never the only difference. */
const COLORS = ['#257de0', '#e8590c', '#1a9c5b'];
const INK = '#191919';
const SOFT = '#666666';

/* ---------- the table ---------- */

/** CSV, TSV or semicolon-separated text -> { columns: [names], rows: [{ name: text }] } */
export function parseTable(text) {
  const src = stripBom(String(text)).replace(/\r\n?/g, '\n');
  const first = src.split('\n').find((l) => l.trim() && !l.startsWith('#')) || '';
  const count = (c) => first.split(c).length;
  const sep = ['\t', ';', ','].sort((a, b) => count(b) - count(a))[0];
  const table = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && !cell.trim()) { quoted = true; cell = ''; } else if (c === sep) { row.push(cell); cell = ''; } else if (c === '\n') {
      table.push([...row, cell]);
      row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) table.push([...row, cell]);
  const lines = table.map((r) => r.map((x) => x.trim())).filter((r) => r.some(Boolean) && !(r[0] || '').startsWith('#'));
  if (lines.length < 2) throw new ElnError('the table needs a line of column names and at least one row of values', 'no_data');
  const seen = new Map();
  const columns = lines[0].map((name, i) => {
    const base = name || `column ${i + 1}`;
    seen.set(base, (seen.get(base) || 0) + 1);
    return seen.get(base) > 1 ? `${base} (${seen.get(base)})` : base;
  });
  const decimalComma = sep === ';';
  return { columns, decimalComma, rows: lines.slice(1).map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i] ?? '']))) };
}

/** A cell as a number, or null. */
export function toNumber(cell, decimalComma = false) {
  let s = String(cell ?? '').trim().replace(/^\u2212/, '-');
  if (decimalComma && /^[-+]?\d+,\d+$/.test(s)) s = s.replace(',', '.');
  if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(s)) return null;
  return Number(s);
}

const UNIT = /^(bio(logical)?[_ ]?)?(rep(licate)?s?|sample([_ ]?id)?|n|animal|mouse|donor|patient|culture|batch|id)$/i;
const AXIS = /time|hour|\bday|^h$|^min|dose|conc|kcl|nacl|[_ (][nuµm]?m\)?$|^ph$|temp|distance|position/i;

/** What the columns most likely are, so that a person starts from a chart and not from a form.
    -> { x, y, group, unit, kind, numeric: [names], text: [names] } */
export function guessColumns({ columns, rows, decimalComma }) {
  const values = (c) => rows.map((r) => r[c]).filter((v) => v !== '');
  /* a measured column may hold a few words ("n.d.", "lost"): it counts as numbers when most of it is */
  const numeric = columns.filter((c) => { const v = values(c); return v.length && v.filter((x) => toNumber(x, decimalComma) !== null).length > v.length * 0.6; });
  const text = columns.filter((c) => !numeric.includes(c));
  const unit = columns.find((c) => UNIT.test(c)) || '';
  const distinct = (c) => new Set(values(c)).size;
  const labels = text.filter((c) => c !== unit && distinct(c) <= 12);
  const axis = numeric.find((c) => c !== unit && AXIS.test(c) && distinct(c) >= 3) || '';
  const measures = numeric.filter((c) => c !== unit && c !== axis);
  const y = measures[measures.length - 1] || ''; // never the replicate number: that is a name, not a measurement
  const x = axis || labels[0] || numeric.find((c) => c !== y && c !== unit) || columns.find((c) => c !== y) || '';
  const group = labels.find((c) => c !== x && distinct(c) <= COLORS.length) || '';
  const kind = axis ? 'line' : numeric.includes(x) && distinct(x) > 6 ? 'scatter' : 'points';
  return { x, y, group, unit, kind, numeric, text };
}

/* ---------- the numbers ---------- */

const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
const sd = (v) => { const m = mean(v); return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1)); };

function logGamma(x) {
  const g = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x;
  const t = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  let s = 1.000000000190015;
  for (const c of g) s += c / ++y;
  return -t + Math.log(2.5066282746310005 * s / x);
}

/** The regularized incomplete beta function, by its continued fraction. */
function incompleteBeta(a, b, x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (x > (a + 1) / (a + b + 2)) return 1 - incompleteBeta(b, a, 1 - x);
  const front = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x)) / a;
  let c = 1, d = 1 - (a + b) * x / (a + 1);
  d = 1 / (Math.abs(d) < 1e-30 ? 1e-30 : d);
  let h = d;
  for (let m = 1; m <= 300; m++) {
    for (const num of [m * (b - m) * x / ((a + 2 * m - 1) * (a + 2 * m)), -(a + m) * (a + b + m) * x / ((a + 2 * m) * (a + 2 * m + 1))]) {
      d = 1 + num * d; d = 1 / (Math.abs(d) < 1e-30 ? 1e-30 : d);
      c = 1 + num / c; if (Math.abs(c) < 1e-30) c = 1e-30;
      h *= d * c;
    }
    if (Math.abs(d * c - 1) < 1e-14) break;
  }
  return front * h;
}

/** The value of t that leaves 2.5 % in each tail, for a 95 % confidence interval of a mean. */
export function t975(df) {
  let lo = 0, hi = 1000;
  for (let i = 0; i < 100; i++) {
    const t = (lo + hi) / 2;
    if (incompleteBeta(df / 2, 0.5, df / (df + t * t)) > 0.05) lo = t; else hi = t;
  }
  return (lo + hi) / 2;
}

function describe(values) {
  const n = values.length;
  const out = { n, mean: mean(values), sd: null, sem: null, ci95: null };
  if (n > 1) {
    out.sd = sd(values);
    out.sem = out.sd / Math.sqrt(n);
    out.ci95 = out.sem * t975(n - 1);
  }
  return out;
}

const round = (x) => (x === null ? null : Number(x.toPrecision(6)));

/* ---------- axes ---------- */

function niceScale(lo, hi, target = 5) {
  if (lo === hi) { const pad = Math.abs(lo) * 0.1 || 1; lo -= pad; hi += pad; }
  const raw = (hi - lo) / target;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw * 0.999);
  const a = Math.floor(lo / step + 1e-9) * step, b = Math.ceil(hi / step - 1e-9) * step;
  const ticks = [];
  for (let i = 0; a + i * step <= b + step / 1e6; i++) ticks.push(Number((a + i * step).toPrecision(12)));
  return { lo: ticks[0], hi: ticks[ticks.length - 1], ticks };
}

function tickText(ticks) {
  const big = Math.max(...ticks.map(Math.abs));
  /* very large and very small numbers in the short form, with every digit the tick has: 1.25e6, never 1.3e6 */
  if (big >= 1e6 || (big > 0 && big < 1e-3)) return ticks.map((t) => (t === 0 ? '0' : t.toExponential().replace('e+', 'e').replaceAll('-', '\u2212')));
  const places = Math.max(...ticks.map((t) => (String(t).split('.')[1] || '').length));
  return ticks.map((t) => t.toFixed(places).replace('-', '\u2212'));
}

/** A column name as a label: 'fold_change' -> 'fold change', 'time_h' -> 'time (h)'. */
const words = (name) => name.replace(/[_ ]\(?(h|hr|hrs|min|s|sec|d|days?|[munµpk]?M|[munµp]g|[munµ]L|[munµ]g\/m[lL]|kDa|bp|kb|nt|nm|mm|cm|[uµ]m|°?C|%)\)?$/, ' ($1)').replaceAll('_', ' ');
const n2 = (x) => String(Math.round(x * 100) / 100);
const textWidth = (s, size) => s.length * size * 0.54;

/* ---------- the chart ---------- */

/** Draw one chart. `table` is what parseTable returns.
    Options: kind, x, y, group, unit (the column that says which rows are the same biological replicate), join (thin
    lines between the values of one replicate), error, log_x, x_label, y_label, title, width_mm, height_mm, and
    source (put into the file, so the figure says where it came from).
    -> { svg, legend, summary: [{ x, group, n, mean, sd, sem, ci95 }], notes: [text], used: {the settings} } */
export function drawPlot(table, options = {}) {
  const guess = guessColumns(table);
  const o = { kind: '', x: '', y: '', group: null, unit: null, join: false, error: 'sd', log_x: false, x_label: '', y_label: '', title: '', width_mm: 85, height_mm: 60, source: null, ...options };
  const col = (key, value) => {
    if (!value) return '';
    const hit = table.columns.find((c) => c === value) || table.columns.find((c) => c.toLowerCase() === String(value).toLowerCase());
    if (!hit) throw new ElnError(`there is no column '${value}' for ${key}. The columns are: ${table.columns.join(', ')}`, 'no_column');
    return hit;
  };
  const y = col('y', o.y) || guess.y;
  let x = col('x', o.x);
  if (!x) x = guess.x !== y ? guess.x : table.columns.find((c) => c !== y) || '';
  const unit = o.unit === null ? guess.unit : col('unit', o.unit);
  let group = o.group === null ? guess.group : col('group', o.group);
  if (group === x || group === y) group = '';
  if (!y || !x) throw new ElnError(`no column with measured numbers was found. Say which with "y". The columns are: ${table.columns.join(', ')}`, 'no_column');
  if (x === y) throw new ElnError(`x and y are both '${x}': choose two different columns`, 'bad_arguments');
  const num = (v) => toNumber(v, table.decimalComma);
  const xNumeric = table.rows.every((r) => r[x] === '' || num(r[x]) !== null);
  const kind = o.kind || (o.x && o.x !== guess.x ? (xNumeric && new Set(table.rows.map((r) => r[x])).size > 2 ? 'line' : 'points') : guess.kind);
  if (!PLOT_KINDS.includes(kind)) throw new ElnError(`kind must be one of ${PLOT_KINDS.join(', ')}`, 'bad_arguments');
  if (!ERROR_BARS.includes(o.error)) throw new ElnError(`error must be one of ${ERROR_BARS.join(', ')}`, 'bad_arguments');
  if (!(o.width_mm >= 30 && o.width_mm <= 400 && o.height_mm >= 25 && o.height_mm <= 400)) throw new ElnError('width_mm is 30 to 400 and height_mm 25 to 400', 'bad_arguments');
  const continuous = kind === 'line' || kind === 'scatter';
  if (continuous && !xNumeric) throw new ElnError(`a ${kind} chart needs numbers on the horizontal axis, and '${x}' holds text. Use points or bars, or choose another column for x`, 'bad_arguments');

  /* the values that can be drawn; what is left out is counted and said */
  const notes = [];
  let left = 0;
  let data = [];
  for (const r of table.rows) {
    const v = num(r[y]);
    if (v === null || r[x] === '') { left += 1; continue; }
    data.push({ x: continuous ? num(r[x]) : r[x], g: group ? r[group] || '(empty)' : '', u: unit ? r[unit] : '', y: v });
  }
  if (!data.length) throw new ElnError(`'${y}' holds no numbers to plot`, 'no_data');
  if (left) notes.push(`${left} row${left > 1 ? 's were' : ' was'} left out: no number in '${y}' or nothing in '${x}'.`);
  const groups = [...new Set(data.map((d) => d.g))];
  if (groups.length > COLORS.length) throw new ElnError(`'${group}' has ${groups.length} different values, and ${COLORS.length} is the most that can be told apart by colour. Use it as x, or plot fewer`, 'too_many_groups');
  if (o.log_x && !continuous) throw new ElnError('log_x is for a line or a scatter', 'bad_arguments');
  if (o.log_x && data.some((d) => d.x <= 0)) throw new ElnError(`a log scale needs every '${x}' above 0, and the data has ${Math.min(...data.map((d) => d.x))}`, 'bad_arguments');

  /* rows of one replicate in one condition are averaged before anything is counted: n is replicates, not readings */
  if (unit && kind !== 'scatter') {
    const by = new Map();
    for (const d of data) {
      const key = JSON.stringify([d.x, d.g, d.u]);
      if (!by.has(key)) by.set(key, []);
      by.get(key).push(d);
    }
    if (by.size < data.length) {
      notes.push(`Rows with the same '${unit}' in the same condition were averaged first, so n counts '${unit}', not rows.`);
      data = [...by.values()].map((v) => ({ ...v[0], y: mean(v.map((d) => d.y)) }));
    }
  }
  const cats = continuous ? [...new Set(data.map((d) => d.x))].sort((a, b) => a - b) : [...new Set(data.map((d) => d.x))];
  if (!continuous && cats.length > 24) throw new ElnError(`'${x}' has ${cats.length} different values, too many to label. Choose another column for x, or use a line or a scatter`, 'too_many_groups');
  const cells = [];
  for (const c of cats) {
    for (const g of groups) {
      const v = data.filter((d) => d.x === c && d.g === g);
      if (v.length) cells.push({ x: c, g, points: v, ...describe(v.map((d) => d.y)) });
    }
  }
  const err = (c) => (kind === 'scatter' || o.error === 'none' ? null : c[o.error]);
  const drawsError = cells.some((c) => err(c) !== null);
  if (kind !== 'scatter' && o.error !== 'none' && cells.some((c) => c.n === 1)) notes.push(drawsError ? 'Where n = 1 there is no error bar.' : 'n = 1 everywhere, so there are no error bars.');

  /* ---- layout, in points (1/72 inch), so text sizes are the printed ones ---- */
  const W = o.width_mm * 72 / 25.4, H = o.height_mm * 72 / 25.4;
  const F = 7, R = 1.9;
  const lows = [...data.map((d) => d.y), ...cells.filter((c) => err(c) !== null).map((c) => c.mean - err(c))];
  const highs = [...data.map((d) => d.y), ...cells.filter((c) => err(c) !== null).map((c) => c.mean + err(c))];
  let lo = Math.min(...lows), hi = Math.max(...highs);
  /* a bar is read by its length, so it starts at zero; points start at zero when zero is near */
  if (kind === 'bars' || (lo >= 0 && lo < hi * 0.6)) lo = Math.min(0, lo);
  if (kind === 'bars') hi = Math.max(0, hi);
  const ys = niceScale(lo, hi, Math.max(3, Math.min(6, Math.round(H / 34))));
  const yText = tickText(ys.ticks);
  const title = o.title || '';
  const xLabel = o.x_label || words(x), yLabel = o.y_label || words(y);
  const legendRow = groups.length > 1;
  const top = 6 + (title ? 12 : 0) + (legendRow ? 11 : 0);
  let leftPad = 8 + F + 5 + Math.max(...yText.map((t) => textWidth(t, F))) + 4;
  const right = 6;
  const longest = continuous ? 0 : Math.max(...cats.map((c) => textWidth(c, F)));
  const turned = !continuous && longest > (W - leftPad - right) / cats.length - 3;
  /* the first turned label runs down to the left, so it needs room there */
  if (turned) leftPad = Math.min(W * 0.4, Math.max(leftPad, (textWidth(cats[0], F) * 0.8 + 3 - (W - right) / cats.length / 2) / (1 - 1 / cats.length / 2)));
  const plotW = W - leftPad - right;
  const band = continuous ? 0 : plotW / cats.length;
  const bottom = 6 + F + 5 + (turned ? Math.min(longest * 0.62, H * 0.35) + F : F + 3);
  const plotH = H - top - bottom;
  if (plotW < 25 || plotH < 25) throw new ElnError('there is no room for the chart at this size: make it larger, or shorten the labels', 'too_small');
  const Y = (v) => top + plotH - (v - ys.lo) / (ys.hi - ys.lo) * plotH;
  const lx = (v) => (o.log_x ? Math.log10(v) : v);
  let xs = null, X;
  if (continuous) {
    const a = lx(cats[0]), b = lx(cats[cats.length - 1]);
    if (o.log_x) {
      const ticks = [];
      for (let e = Math.floor(a); e <= Math.ceil(b); e++) ticks.push(e);
      if (ticks.length === 1) ticks.push(ticks[0] + 1);
      xs = { lo: ticks[0], hi: ticks[ticks.length - 1], ticks, text: ticks.map((e) => String(Number((10 ** e).toPrecision(3)))) };
    } else {
      /* a time course or a titration with few steps is labelled at its own steps */
      const s = niceScale(a, b, Math.max(3, Math.min(7, Math.round(plotW / 34))));
      const own = cats.length <= 8 && cats.every((c, i) => !i || (c - cats[i - 1]) / (b - a) * plotW > textWidth(String(c), F) + 5);
      xs = own ? { lo: s.lo, hi: s.hi, ticks: cats, text: tickText(cats) } : { ...s, text: tickText(s.ticks) };
    }
    const inset = 5;
    X = (v) => leftPad + inset + (lx(v) - xs.lo) / (xs.hi - xs.lo) * (plotW - 2 * inset);
  }
  const slot = continuous ? 0 : Math.min(band * 0.82 / groups.length, 30);
  const center = (c, g) => (continuous ? X(c) : leftPad + band * (cats.indexOf(c) + 0.5) + (groups.indexOf(g) - (groups.length - 1) / 2) * slot);

  const mark = (cx, cy, i, r, extra = '') => (i === 1 ? `<rect x="${n2(cx - r * 0.9)}" y="${n2(cy - r * 0.9)}" width="${n2(r * 1.8)}" height="${n2(r * 1.8)}"${extra}/>`
    : i === 2 ? `<path d="M${n2(cx)} ${n2(cy - r * 1.15)}L${n2(cx + r * 1.1)} ${n2(cy + r * 0.85)}H${n2(cx - r * 1.1)}Z"${extra}/>`
      : `<circle cx="${n2(cx)}" cy="${n2(cy)}" r="${n2(r)}"${extra}/>`);
  const text = (tx, ty, s, attrs = '') => `<text x="${n2(tx)}" y="${n2(ty)}"${attrs}>${esc(s)}</text>`;
  const line = (x1, y1, x2, y2, attrs = '') => `<path d="M${n2(x1)} ${n2(y1)}L${n2(x2)} ${n2(y2)}"${attrs}/>`;
  const errorBar = (cx, c, w) => {
    const e = err(c);
    if (e === null || e === 0) return '';
    const a = Y(c.mean + e), b = Y(c.mean - e);
    return `<path d="M${n2(cx - w)} ${n2(a)}H${n2(cx + w)}M${n2(cx)} ${n2(a)}V${n2(b)}M${n2(cx - w)} ${n2(b)}H${n2(cx + w)}" fill="none" stroke="${INK}" stroke-width="0.75"/>`;
  };
  const tip = (c, d) => `<title>${esc([continuous ? `${words(x)} ${d.x}` : d.x, d.g, d.u ? `${unit} ${d.u}` : '', `${words(y)} ${round(d.y)}`].filter(Boolean).join(', '))}</title>`;

  const under = [], over = [];
  if (kind === 'scatter') {
    for (const d of data) {
      const i = groups.indexOf(d.g);
      over.push(`<g fill="${COLORS[i]}" fill-opacity="0.75" stroke="#ffffff" stroke-width="0.4">${tip(null, d)}${mark(X(d.x), Y(d.y), i, R)}</g>`);
    }
  } else if (kind === 'line') {
    groups.forEach((g, i) => {
      const own = cells.filter((c) => c.g === g);
      under.push(`<path d="${own.map((c, k) => `${k ? 'L' : 'M'}${n2(X(c.x))} ${n2(Y(c.mean))}`).join('')}" fill="none" stroke="${COLORS[i]}" stroke-width="1.2" stroke-linejoin="round"/>`);
      for (const c of own) {
        under.push(errorBar(X(c.x), c, 1.8));
        for (const d of c.n > 1 ? c.points : []) over.push(`<g fill="${COLORS[i]}" fill-opacity="0.4">${tip(c, d)}${mark(X(d.x), Y(d.y), i, 1.2)}</g>`);
        over.push(`<g fill="${COLORS[i]}" stroke="#ffffff" stroke-width="0.5"><title>${esc(`${words(x)} ${c.x}${g ? ', ' + g : ''}: mean ${round(c.mean)}, n = ${c.n}`)}</title>${mark(X(c.x), Y(c.mean), i, 2.2)}</g>`);
      }
    });
  } else {
    if (o.join && unit) {
      for (const g of groups) {
        for (const u of new Set(data.filter((d) => d.g === g).map((d) => d.u))) {
          const own = cats.map((c) => data.find((d) => d.g === g && d.u === u && d.x === c)).filter(Boolean);
          if (u !== '' && own.length > 1) under.push(`<path d="${own.map((d, k) => `${k ? 'L' : 'M'}${n2(center(d.x, g))} ${n2(Y(d.y))}`).join('')}" fill="none" stroke="#9a9a9a" stroke-width="0.6"/>`);
        }
      }
    }
    for (const c of cells) {
      const i = groups.indexOf(c.g), cx = center(c.x, c.g), half = slot * 0.36;
      if (kind === 'bars') {
        const a = Y(Math.max(0, c.mean)), b = Y(Math.min(0, c.mean));
        under.push(`<rect x="${n2(cx - half)}" y="${n2(a)}" width="${n2(half * 2)}" height="${n2(b - a)}" fill="${COLORS[i]}" fill-opacity="0.35"/>`);
      } else if (c.n > 1) over.push(line(cx - half, Y(c.mean), cx + half, Y(c.mean), ` stroke="${INK}" stroke-width="1.1"`));
      over.push(errorBar(cx, c, half * 0.45));
      /* values that would cover each other are moved sideways, never up or down; joined replicates stay in line */
      const placed = [];
      for (const d of [...c.points].sort((p, q) => p.y - q.y)) {
        let dx = 0;
        const py = Y(d.y);
        for (let k = 0; k < 40 && !(o.join && unit); k++) {
          dx = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * R * 1.1;
          if (Math.abs(dx) > slot * 0.46) { dx = 0; break; }
          if (placed.every((q) => (q.x - dx) ** 2 + (q.y - py) ** 2 >= (2 * R) ** 2)) break;
        }
        placed.push({ x: dx, y: py });
        over.push(`<g fill="${COLORS[i]}" stroke="#ffffff" stroke-width="0.4">${tip(c, d)}${mark(cx + dx, py, i, R)}</g>`);
      }
    }
  }

  const axes = [`<path d="M${n2(leftPad)} ${n2(top)}V${n2(top + plotH)}H${n2(leftPad + plotW)}" fill="none" stroke="${INK}" stroke-width="0.6"/>`];
  if (ys.lo < 0 && ys.hi > 0) axes.push(line(leftPad, Y(0), leftPad + plotW, Y(0), ` stroke="#b5b5b5" stroke-width="0.5"`));
  ys.ticks.forEach((t, i) => axes.push(line(leftPad - 2.5, Y(t), leftPad, Y(t), ` stroke="${INK}" stroke-width="0.6"`), text(leftPad - 4, Y(t) + F * 0.35, yText[i], ' text-anchor="end"')));
  if (continuous) {
    xs.ticks.forEach((t, i) => {
      const px = X(o.log_x ? 10 ** t : t);
      axes.push(line(px, top + plotH, px, top + plotH + 2.5, ` stroke="${INK}" stroke-width="0.6"`), text(px, top + plotH + 4 + F, xs.text[i], ' text-anchor="middle"'));
    });
  } else {
    cats.forEach((c, i) => {
      const px = leftPad + band * (i + 0.5), py = top + plotH + 4 + F;
      axes.push(turned ? text(px + 2, py - 2, c, ` text-anchor="end" transform="rotate(-38 ${n2(px + 2)} ${n2(py - 2)})"`) : text(px, py, c, ' text-anchor="middle"'));
    });
  }
  const labels = [text(leftPad + plotW / 2, H - 5, xLabel, ' text-anchor="middle"'),
    text(8 + F * 0.3, top + plotH / 2, yLabel, ` text-anchor="middle" transform="rotate(-90 ${n2(8 + F * 0.3)} ${n2(top + plotH / 2)})"`)];
  if (title) labels.push(text(leftPad, 13, title, ' font-size="8" font-weight="bold"'));
  if (legendRow) {
    let at = leftPad;
    groups.forEach((g, i) => {
      labels.push(`<g fill="${COLORS[i]}">${mark(at + 3, top - 8, i, 2.3)}</g>`, text(at + 8, top - 5.6, g));
      at += 8 + textWidth(g, F) + 10;
    });
  }

  /* ---- what was drawn, in words ---- */
  const ns = [...new Set(cells.map((c) => c.n))].sort((a, b) => a - b);
  const count = ns.length === 1 ? `n = ${ns[0]}` : `n = ${ns[0]} to ${ns[ns.length - 1]}`;
  const what = unit ? words(unit) : 'row of the table';
  const barName = { sd: 'SD', sem: 'SEM', ci95: '95% confidence interval of the mean' }[o.error];
  let legend = kind === 'scatter' ? `${yLabel} against ${xLabel}${group ? `, by ${words(group)}` : ''}. Each point is one row of the table (${data.length} in all).`
    : `${yLabel} by ${xLabel}${group ? ` and ${words(group)}` : ''}. ${ns[ns.length - 1] === 1 ? `Each ${kind === 'bars' ? 'bar' : 'mark'} is one ${what}` : kind === 'line' ? `Line and large marks: mean; small marks: each ${what}` : `Each point is one ${what}; ${kind === 'bars' ? 'bar' : 'line'}: mean`}`
      + `${drawsError ? `; error bars: ${barName}` : ''} (${count}${unit ? '' : ', counting rows'}).${o.join && unit && !continuous ? ` Thin lines join the same ${what}.` : ''}`;
  legend = legend[0].toUpperCase() + legend.slice(1);
  const used = { kind, x, y, group, unit, join: !!(o.join && unit), error: o.error, log_x: !!o.log_x, x_label: o.x_label, y_label: o.y_label, title, width_mm: o.width_mm, height_mm: o.height_mm };
  const origin = { made_by: 'AI_ELN plot_data', ...(o.source || {}), settings: used };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${n2(o.width_mm)}mm" height="${n2(o.height_mm)}mm" viewBox="0 0 ${n2(W)} ${n2(H)}" role="img" font-family="Helvetica, Arial, sans-serif" font-size="${F}" fill="${INK}">\n`
    + `<title>${esc(title || `${yLabel} by ${xLabel}`)}</title>\n<desc>${esc(legend)}\n${esc(JSON.stringify(origin))}</desc>\n`
    + `<rect width="${n2(W)}" height="${n2(H)}" fill="#ffffff"/>\n${axes.join('\n')}\n${[...under, ...over].filter(Boolean).join('\n')}\n${labels.join('\n')}\n</svg>\n`;
  return {
    svg, legend, notes, used,
    summary: kind === 'scatter' ? [] : cells.map((c) => ({ x: c.x, ...(group ? { group: c.g } : {}), n: c.n, mean: round(c.mean), sd: round(c.sd), sem: round(c.sem), ci95: round(c.ci95) })),
  };
}
