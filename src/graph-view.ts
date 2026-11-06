import {
	ItemView,
	Menu,
	Notice,
	WorkspaceLeaf,
	moment,
	setIcon,
} from 'obsidian';
import type TaskTrackerPlugin from './main';
import { plainPreview } from './notes';
import {
	bucketEnd,
	bucketList,
	bucketStart,
	bucketTotals,
	dailyCounts,
	firstDate,
	shiftBucket,
} from './stats';
import type { GraphType, GraphUnit, LogEntry, Note, Task } from './types';

export const VIEW_TYPE_GRAPH = 'frequency-calendar-graph';

const EXPORT_FOLDER = 'Task Tracker exports'; // where Save as PNG / SVG puts files
const MAX_BUCKETS = 800; // keeps "All time" readable and fast on long histories
const BAR_LIMIT = 60; // beyond this many buckets bars would be hairlines, so lines are used
const MORPH_MS = 380;
const FADE_MS = 260;
const PAD = { left: 40, right: 12, top: 14, bottom: 36 };
const SVG_NS = 'http://www.w3.org/2000/svg';

const RANGES: Record<GraphUnit, number[]> = {
	day: [14, 30, 90, 180, 365, 0],
	week: [8, 12, 26, 52, 0],
	month: [6, 12, 24, 36, 0],
	year: [3, 5, 10, 0],
};

interface NoteHit {
	task: Task;
	date: string;
	text: string;
}

interface Tick {
	v: number;
	label: string;
	alpha: number;
}

interface Series {
	task: Task;
	raw: (number | null)[]; // real counts; null = before the task existed
	vals: (number | null)[]; // what gets drawn (raw, or 0-100 when normalized)
	alpha: number; // 1 = fully visible; below 1 while a task fades in or out
}

interface Model {
	unit: GraphUnit;
	buckets: string[]; // bucket start dates, oldest first
	series: Series[];
	top: number;
	ticks: Tick[];
	normalize: boolean;
	partial: boolean; // the last bucket is still in progress
	notes: Map<number, NoteHit[]>; // by bucket index
	endB: string;
	firstB: string;
	curB: string;
	span: number; // buckets in a full window
	all: boolean;
	canBack: boolean;
	canForward: boolean;
}

// Everything needed to draw the chart once. Animations blend two frames.
interface Frame {
	model: Model;
	type: GraphType;
	smooth: number; // 0 = straight segments, 1 = smooth curve, in between = a morph
	w: number;
	h: number;
}

interface Theme {
	text: string;
	strong: string;
	grid: string;
	bg: string;
	font: string;
}

interface Layout {
	w: number;
	totalH: number;
	left: number;
	top: number;
	plotW: number;
	plotH: number;
	band: number;
	n: number;
}

interface Pt {
	x: number;
	y: number;
}

interface Seg {
	x0: number;
	y0: number;
	c1x: number;
	c1y: number;
	c2x: number;
	c2y: number;
	x1: number;
	y1: number;
}

const FALLBACK_THEME: Theme = {
	text: '#888888',
	strong: '#222222',
	grid: '#dddddd',
	bg: '#ffffff',
	font: 'sans-serif',
};

// ---------- small helpers ----------

const lerp = (a: number, b: number, p: number) => a + (b - a) * p;
const chartHeight = (w: number) =>
	Math.round(Math.min(380, Math.max(220, w * 0.46)));
const reducedMotion = () =>
	window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function niceScale(max: number): { top: number; step: number } {
	if (max <= 4) return { top: Math.max(1, Math.ceil(max)), step: 1 };
	const rough = max / 4;
	const pow = Math.pow(10, Math.floor(Math.log10(rough)));
	const f = rough / pow;
	const mult = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
	const step = mult * pow;
	return { top: Math.ceil(max / step) * step, step };
}

function makeTicks(top: number, step: number, normalize: boolean): Tick[] {
	const out: Tick[] = [];
	const count = Math.round(top / step);
	for (let k = 0; k <= count; k++) {
		const v = k * step;
		out.push({ v, label: normalize ? `${v}%` : String(v), alpha: 1 });
	}
	return out;
}

function shortLabel(start: string, unit: GraphUnit, first: boolean): string {
	const m = moment(start);
	if (unit === 'month')
		return first || m.month() === 0 ? m.format('MMM YY') : m.format('MMM');
	if (unit === 'year') return m.format('YYYY');
	return m.format('D MMM');
}

function fullLabel(start: string, unit: GraphUnit, wk: number): string {
	const m = moment(start);
	if (unit === 'day') return m.format('dddd, D MMMM YYYY');
	if (unit === 'month') return m.format('MMMM YYYY');
	if (unit === 'year') return m.format('YYYY');
	const end = moment(bucketEnd(start, 'week', wk));
	return `Week of ${m.format('D MMM')} – ${end.format('D MMM YYYY')}`;
}

function iconSvg(parent: HTMLElement): SVGSVGElement {
	return parent.createSvg('svg', {
		attr: {
			viewBox: '0 0 24 24',
			fill: 'none',
			stroke: 'currentColor',
			'stroke-width': 1.8,
			'stroke-linecap': 'round',
			'stroke-linejoin': 'round',
		},
	});
}

function lineIcon(parent: HTMLElement) {
	iconSvg(parent).createSvg('polyline', {
		attr: { points: '3 17 9 11 13 15 21 6' },
	});
}

function barIcon(parent: HTMLElement) {
	iconSvg(parent).createSvg('path', {
		attr: { d: 'M6 20V11M12 20V4M18 20v-6' },
	});
}

function zigzagIcon(parent: HTMLElement) {
	iconSvg(parent).createSvg('polyline', {
		attr: { points: '3 17 8 7 14 15 21 6' },
	});
}

function waveIcon(parent: HTMLElement) {
	iconSvg(parent).createSvg('path', {
		attr: { d: 'M3 16C7 6 11 6 13 12S18 18 21 6' },
	});
}

// ---------- curves ----------

// Segments through the points, as cubic curves. smooth = 0 gives straight lines,
// 1 gives a monotone curve (it never overshoots a data point), and anything between
// is a blend, which is what the straight/smooth morph draws.
function segments(pts: Pt[], smooth: number): Seg[] {
	const n = pts.length;
	const out: Seg[] = [];
	if (n < 2) return out;

	const d: number[] = [];
	for (let i = 0; i < n - 1; i++) {
		const a = pts[i];
		const b = pts[i + 1];
		d.push(a && b && b.x !== a.x ? (b.y - a.y) / (b.x - a.x) : 0);
	}

	// tangents: zero at turning points, so peaks and valleys stay exactly on the data
	const m = new Array<number>(n).fill(0);
	m[0] = d[0] ?? 0;
	m[n - 1] = d[n - 2] ?? 0;
	for (let i = 1; i < n - 1; i++) {
		const a = d[i - 1] ?? 0;
		const b = d[i] ?? 0;
		m[i] = a * b <= 0 ? 0 : (a + b) / 2;
	}
	for (let i = 0; i < n - 1; i++) {
		const di = d[i] ?? 0;
		if (di === 0) {
			m[i] = 0;
			m[i + 1] = 0;
			continue;
		}
		const a = (m[i] ?? 0) / di;
		const b = (m[i + 1] ?? 0) / di;
		const s = a * a + b * b;
		if (s > 9) {
			const t = 3 / Math.sqrt(s);
			m[i] = t * a * di;
			m[i + 1] = t * b * di;
		}
	}

	for (let i = 0; i < n - 1; i++) {
		const a = pts[i];
		const b = pts[i + 1];
		if (!a || !b) continue;
		const dx = b.x - a.x;
		const sy1 = a.y + (b.y - a.y) / 3; // straight
		const sy2 = b.y - (b.y - a.y) / 3;
		const my1 = a.y + ((m[i] ?? 0) * dx) / 3; // smooth
		const my2 = b.y - ((m[i + 1] ?? 0) * dx) / 3;
		out.push({
			x0: a.x,
			y0: a.y,
			c1x: a.x + dx / 3,
			c1y: lerp(sy1, my1, smooth),
			c2x: b.x - dx / 3,
			c2y: lerp(sy2, my2, smooth),
			x1: b.x,
			y1: b.y,
		});
	}
	return out;
}

function pathOf(segs: Seg[]): string {
	const f = (v: number) => v.toFixed(2);
	let d = '';
	segs.forEach((s, i) => {
		if (i === 0) d += `M${f(s.x0)},${f(s.y0)}`;
		d += ` C${f(s.c1x)},${f(s.c1y)} ${f(s.c2x)},${f(s.c2y)} ${f(s.x1)},${f(s.y1)}`;
	});
	return d;
}

// ---------- blending two frames (the morph) ----------

function blendTicks(a: Tick[], b: Tick[], p: number): Tick[] {
	const out = new Map<string, Tick>();
	for (const t of a)
		out.set(`${t.v}|${t.label}`, { ...t, alpha: t.alpha * (1 - p) });
	for (const t of b) {
		const key = `${t.v}|${t.label}`;
		const ex = out.get(key);
		if (ex) ex.alpha = ex.alpha + t.alpha * p;
		else out.set(key, { ...t, alpha: t.alpha * p });
	}
	return [...out.values()];
}

// Same buckets: the points line up, so the chart can glide from one to the other
function canMorph(a: Model, b: Model): boolean {
	return (
		a.unit === b.unit &&
		a.buckets.length === b.buckets.length &&
		a.buckets.every((v, i) => v === b.buckets[i])
	);
}

function blend(a: Model, b: Model, p: number): Model {
	const fa = new Map(a.series.map((s) => [s.task.id, s] as const));
	const fb = new Map(b.series.map((s) => [s.task.id, s] as const));

	const ids: string[] = b.series.map((s) => s.task.id);
	for (const s of a.series) if (!fb.has(s.task.id)) ids.push(s.task.id);

	const series: Series[] = [];
	for (const id of ids) {
		const x = fa.get(id);
		const y = fb.get(id);
		const base = y ?? x;
		if (!base) continue;

		const from = (x ?? base).vals;
		const to = (y ?? base).vals;
		const vals = to.map((v, i) => {
			const u = from[i] ?? null;
			if (v === null) return null;
			if (u === null) return v;
			return lerp(u, v, p);
		});

		series.push({
			task: base.task,
			raw: base.raw,
			vals,
			alpha: lerp(x?.alpha ?? 0, y?.alpha ?? 0, p),
		});
	}

	return {
		...b,
		series,
		top: lerp(a.top, b.top, p),
		ticks: blendTicks(a.ticks, b.ticks, p),
	};
}

// Nothing visible changed, so there's nothing to animate
function sameFrame(a: Frame, b: Frame): boolean {
	if (
		a.type !== b.type ||
		a.smooth !== b.smooth ||
		a.w !== b.w ||
		a.h !== b.h
	)
		return false;
	const x = a.model;
	const y = b.model;
	if (x.top !== y.top || x.series.length !== y.series.length) return false;
	if (
		x.buckets.length !== y.buckets.length ||
		x.buckets.some((v, i) => v !== y.buckets[i])
	) {
		return false;
	}
	return x.series.every((s, i) => {
		const t = y.series[i];
		return (
			!!t &&
			t.task.id === s.task.id &&
			t.task.color === s.task.color &&
			t.alpha === s.alpha &&
			t.vals.length === s.vals.length &&
			s.vals.every((v, j) => v === t.vals[j])
		);
	});
}

// ---------- the chart itself ----------

// Draws the whole chart as an SVG. All colours are concrete values, so the same
// drawing works on screen and when it's saved as a file. `exp` adds a title and a legend.
function buildChart(
	m: Model,
	type: GraphType,
	theme: Theme,
	w: number,
	baseH: number,
	exp: { title: string } | null,
	smooth: number,
): { svg: SVGSVGElement; lay: Layout; hover: SVGGElement } {
	const n = m.buckets.length;

	// an export gets a title and a legend above the plot
	let headH = 0;
	const legend: { task: Task; x: number; y: number }[] = [];
	if (exp) {
		let x = PAD.left;
		let y = 50;
		for (const s of m.series) {
			const itemW = 24 + s.task.name.length * 6.6;
			if (x + itemW > w - PAD.right && x > PAD.left) {
				x = PAD.left;
				y += 18;
			}
			legend.push({ task: s.task, x, y });
			x += itemW + 12;
		}
		headH = y + 8;
	}

	const top = PAD.top + headH;
	const plotW = Math.max(10, w - PAD.left - PAD.right);
	const plotH = Math.max(40, baseH - PAD.top - PAD.bottom);
	const totalH = top + plotH + PAD.bottom;
	const band = plotW / Math.max(1, n);
	const lay: Layout = {
		w,
		totalH,
		left: PAD.left,
		top,
		plotW,
		plotH,
		band,
		n,
	};
	const cx = (i: number) => lay.left + (i + 0.5) * band;
	const yOf = (v: number) => top + plotH * (1 - v / m.top);

	const svg = document.createElementNS(SVG_NS, 'svg');
	svg.setAttribute('xmlns', SVG_NS);
	svg.setAttribute('width', String(w));
	svg.setAttribute('height', String(totalH));
	svg.setAttribute('viewBox', `0 0 ${w} ${totalH}`);

	const put = (
		x: number,
		y: number,
		s: string,
		o: {
			anchor?: string;
			size?: number;
			fill?: string;
			weight?: string;
			opacity?: number;
		} = {},
	) => {
		const t = svg.createSvg('text', {
			attr: {
				x,
				y,
				'text-anchor': o.anchor ?? 'start',
				'font-size': o.size ?? 11,
				'font-family': theme.font,
				'font-weight': o.weight ?? '400',
				fill: o.fill ?? theme.text,
				opacity: o.opacity ?? 1,
			},
		});
		t.textContent = s;
	};

	if (exp) {
		svg.createSvg('rect', {
			attr: { x: 0, y: 0, width: w, height: totalH, fill: theme.bg },
		});
		put(PAD.left, 24, exp.title, {
			size: 14,
			fill: theme.strong,
			weight: '600',
		});
		for (const l of legend) {
			svg.createSvg('rect', {
				attr: {
					x: l.x,
					y: l.y - 9,
					width: 10,
					height: 10,
					rx: 2,
					fill: l.task.color,
				},
			});
			put(l.x + 15, l.y, l.task.name, { size: 12, fill: theme.strong });
		}
	}

	// grid and y axis (ticks fade in and out while the scale changes)
	for (const t of m.ticks) {
		if (t.alpha < 0.02 || t.v > m.top + 1e-6) continue;
		const y = yOf(t.v);
		svg.createSvg('line', {
			attr: {
				x1: lay.left,
				x2: lay.left + plotW,
				y1: y,
				y2: y,
				stroke: theme.grid,
				'stroke-width': 1,
				opacity: t.alpha,
			},
		});
		put(lay.left - 6, y + 4, t.label, { anchor: 'end', opacity: t.alpha });
	}

	// x axis labels, thinned out so they never overlap
	const every = Math.max(1, Math.ceil(64 / band));
	for (let i = 0; i < n; i += every) {
		const b = m.buckets[i];
		if (b === undefined) continue;
		put(cx(i), top + plotH + 26, shortLabel(b, m.unit, i === 0), {
			anchor: 'middle',
		});
	}

	// bars share each bucket; a task that is fading in or out takes up less room
	const group = band * 0.76;
	const alphaSum = Math.max(
		1,
		m.series.reduce((acc, s) => acc + s.alpha, 0),
	);
	const bw = group / alphaSum;
	const starts: number[] = [];
	let acc = 0;
	for (const s of m.series) {
		starts.push(acc);
		acc += s.alpha * bw;
	}

	// the data
	m.series.forEach((s, si) => {
		if (s.alpha < 0.02) return;

		if (type === 'bar') {
			s.vals.forEach((v, i) => {
				if (v === null || v <= 0) return;
				const hgt = Math.max(2, (v / m.top) * plotH);
				svg.createSvg('rect', {
					attr: {
						x: cx(i) - group / 2 + (starts[si] ?? 0),
						y: top + plotH - hgt,
						width: Math.max(0.5, s.alpha * bw - (bw > 6 ? 1 : 0)),
						height: hgt,
						rx: bw > 6 ? 2 : 0,
						fill: s.task.color,
						opacity: m.partial && i === n - 1 ? 0.5 : 1,
					},
				});
			});
			return;
		}

		const pts: { i: number; x: number; y: number }[] = [];
		s.vals.forEach((v, i) => {
			if (v !== null) pts.push({ i, x: cx(i), y: yOf(v) });
		});
		const last = pts[pts.length - 1];
		if (!last) return;

		// the unfinished last bucket is dashed
		const segs = segments(pts, smooth);
		const dashLast = m.partial && last.i === n - 1 && segs.length > 0;
		const solid = dashLast ? segs.slice(0, -1) : segs;
		if (solid.length > 0) {
			svg.createSvg('path', {
				attr: {
					d: pathOf(solid),
					fill: 'none',
					stroke: s.task.color,
					'stroke-width': 2,
					'stroke-linejoin': 'round',
					'stroke-linecap': 'round',
					opacity: s.alpha,
				},
			});
		}
		const tail = segs[segs.length - 1];
		if (dashLast && tail) {
			svg.createSvg('path', {
				attr: {
					d: pathOf([tail]),
					fill: 'none',
					stroke: s.task.color,
					'stroke-width': 2,
					'stroke-dasharray': '4 4',
					'stroke-linecap': 'round',
					opacity: s.alpha,
				},
			});
		}
		if (n <= 60 || pts.length === 1) {
			for (const p of pts) {
				svg.createSvg('circle', {
					attr: {
						cx: p.x,
						cy: p.y,
						r: 3,
						fill: s.task.color,
						opacity: s.alpha,
					},
				});
			}
		}
	});

	// note markers: short bars under the axis, one per task with a note in that bucket
	m.notes.forEach((hits, i) => {
		const seen: Task[] = [];
		for (const h of hits)
			if (!seen.some((t) => t.id === h.task.id)) seen.push(h.task);
		const shown = seen.slice(0, 4);
		const barW = 8;
		const gap = 2;
		const total = shown.length * barW + (shown.length - 1) * gap;
		shown.forEach((t, j) => {
			svg.createSvg('rect', {
				attr: {
					x: cx(i) - total / 2 + j * (barW + gap),
					y: top + plotH + 6,
					width: barW,
					height: 3,
					rx: 1.5,
					fill: t.color,
				},
			});
		});
	});

	const hover = svg.createSvg('g', { attr: { 'pointer-events': 'none' } });

	// transparent layer that catches the pointer (not part of an export)
	if (!exp) {
		svg.createSvg('rect', {
			cls: 'tt-gr-hit',
			attr: {
				x: lay.left,
				y: top,
				width: plotW,
				height: plotH + 14,
				fill: 'transparent',
				'data-tt-open-cal': '',
			},
		});
	}

	return { svg, lay, hover };
}

// ---------- the page ----------

export class GraphView extends ItemView {
	plugin: TaskTrackerPlugin;
	data: { entries: LogEntry[]; notes: Note[] } | null = null;
	model: Model | null = null;

	wrap: HTMLElement | null = null;
	host: HTMLElement | null = null;
	hint: HTMLElement | null = null;
	smoothEl: HTMLElement | null = null;
	chart: { lay: Layout; hover: SVGGElement } | null = null;
	curType: GraphType = 'line';
	theme: Theme = FALLBACK_THEME;
	tipEl: HTMLElement | null = null;
	hoverIdx = -1;

	shown: Frame | null = null; // what's on screen right now (also mid-animation)
	anim: number | null = null;

	ro: ResizeObserver | null = null;
	roTimer: number | null = null;
	lastW = 0;
	renderId = 0;
	spinNext = false;

	constructor(leaf: WorkspaceLeaf, plugin: TaskTrackerPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType() {
		return VIEW_TYPE_GRAPH;
	}

	getDisplayText() {
		return 'Graph';
	}

	getIcon() {
		return 'trending-up';
	}

	async onOpen() {
		this.plugin.store.clearCache();
		// Refresh whenever you come back to this tab
		this.registerEvent(
			this.app.workspace.on('active-leaf-change', (leaf) => {
				if (leaf === this.leaf) {
					this.plugin.store.clearCache();
					void this.render();
				}
			}),
		);
		// tapping anywhere outside the chart dismisses a pinned tooltip
		this.registerDomEvent(document, 'pointerdown', (e) => {
			const t = e.target as Node | null;
			if (this.wrap && t && !this.wrap.contains(t)) this.hideTip();
		});
		await this.render();
	}

	async onClose() {
		this.cancelAnim();
		this.ro?.disconnect();
		if (this.roTimer !== null) window.clearTimeout(this.roTimer);
		this.hideTip();
	}

	// ---------- data ----------

	buildModel(): Model | null {
		const data = this.data;
		if (!data) return null;
		const cfg = this.plugin.settings;
		const wk = cfg.weekStartsOn;
		const unit = cfg.graphUnit;
		const today = moment().format('YYYY-MM-DD');
		const visible = this.plugin.visibleTasks();

		// each task's own counts, and the day it began (never before it existed)
		const perTask = visible.map((task) => {
			const counts = dailyCounts(data.entries, task.id);
			let incept = firstDate(counts);
			if (task.createdAt && (!incept || task.createdAt < incept))
				incept = task.createdAt;
			return { task, counts, incept };
		});

		const hitsAll: NoteHit[] = [];
		if (cfg.graphNotes) {
			const byId = new Map(visible.map((t) => [t.id, t] as const));
			for (const n of data.notes) {
				const t = byId.get(n.taskId);
				if (t) hitsAll.push({ task: t, date: n.date, text: n.text });
			}
		}

		let minDate: string | undefined;
		for (const p of perTask) {
			if (p.incept && (!minDate || p.incept < minDate))
				minDate = p.incept;
		}
		for (const h of hitsAll)
			if (!minDate || h.date < minDate) minDate = h.date;
		if (!minDate) return null; // nothing logged at all

		const curB = bucketStart(today, unit, wk);
		let firstB = bucketStart(minDate, unit, wk);
		if (firstB > curB) firstB = curB;

		// how many buckets the window holds, and where it ends
		const range = cfg.graphRanges[unit];
		const all = range === 0;
		let span = all ? bucketList(firstB, curB, unit, wk).length : range;
		if (span > MAX_BUCKETS) span = MAX_BUCKETS;

		let endB = curB;
		if (!all && cfg.graphAnchor !== '') {
			const a = bucketStart(cfg.graphAnchor, unit, wk);
			endB = a > curB ? curB : a < firstB ? firstB : a;
		}
		const startB = shiftBucket(endB, unit, -(span - 1), wk);
		const shownStart = startB < firstB ? firstB : startB; // nothing before the first entry
		const buckets = bucketList(shownStart, endB, unit, wk);
		if (buckets.length === 0) return null;

		const series: Series[] = perTask.map((p) => {
			const totals = bucketTotals(p.counts, unit, wk);
			const incB = p.incept ? bucketStart(p.incept, unit, wk) : null;
			const raw = buckets.map((b) =>
				incB !== null && b >= incB ? (totals.get(b) ?? 0) : null,
			);
			let max = 0;
			for (const v of raw) if (v !== null && v > max) max = v;
			const vals = cfg.graphNormalize
				? raw.map((v) =>
						v === null ? null : max > 0 ? (v / max) * 100 : 0,
					)
				: raw;
			return { task: p.task, raw, vals, alpha: 1 };
		});

		let top = 100;
		let step = 25;
		if (!cfg.graphNormalize) {
			let mx = 0;
			for (const s of series)
				for (const v of s.vals) if (v !== null && v > mx) mx = v;
			const sc = niceScale(mx);
			top = sc.top;
			step = sc.step;
		}

		const index = new Map(buckets.map((b, i) => [b, i] as const));
		const notes = new Map<number, NoteHit[]>();
		for (const h of hitsAll) {
			const i = index.get(bucketStart(h.date, unit, wk));
			if (i === undefined) continue;
			const list = notes.get(i) ?? [];
			list.push(h);
			notes.set(i, list);
		}
		for (const list of notes.values())
			list.sort((a, b) => a.date.localeCompare(b.date));

		return {
			unit,
			buckets,
			series,
			top,
			ticks: makeTicks(top, step, cfg.graphNormalize),
			normalize: cfg.graphNormalize,
			partial: endB === curB,
			notes,
			endB,
			firstB,
			curB,
			span,
			all,
			canBack: !all && shownStart > firstB,
			canForward: !all && endB < curB,
		};
	}

	rangeLabel(m: Model): string {
		const wk = this.plugin.settings.weekStartsOn;
		const today = moment().format('YYYY-MM-DD');
		const s = moment(m.buckets[0] ?? m.endB);
		const endStr = bucketEnd(m.endB, m.unit, wk);
		const e = moment(endStr > today ? today : endStr);
		if (s.year() === e.year())
			return `${s.format('D MMM')} – ${e.format('D MMM YYYY')}`;
		return `${s.format('D MMM YYYY')} – ${e.format('D MMM YYYY')}`;
	}

	effectiveType(m: Model): GraphType {
		const t = this.plugin.settings.graphType;
		return t === 'bar' && m.buckets.length > BAR_LIMIT ? 'line' : t;
	}

	readTheme(): Theme {
		const cs = getComputedStyle(this.contentEl);
		const v = (name: string, fb: string) =>
			cs.getPropertyValue(name).trim() || fb;
		return {
			text: v('--text-muted', FALLBACK_THEME.text),
			strong: v('--text-normal', FALLBACK_THEME.strong),
			grid: v('--background-modifier-border', FALLBACK_THEME.grid),
			bg: v('--background-primary', FALLBACK_THEME.bg),
			font: cs.fontFamily || FALLBACK_THEME.font,
		};
	}

	// ---------- drawing the page ----------

	async render() {
		const id = ++this.renderId;
		const [entries, notes] = await Promise.all([
			this.plugin.store.loadAll(),
			this.plugin.store.loadAllNotes(),
		]);
		if (id !== this.renderId) return; // a newer render started while loading

		this.data = { entries, notes };
		const model = this.buildModel();
		this.model = model;

		// what's on screen now, so the new chart can animate from it
		const prev = this.shown;
		this.cancelAnim();

		const cfg = this.plugin.settings;
		const unit = cfg.graphUnit;
		const save = () => void this.plugin.saveSettings();

		const root = this.contentEl;
		const scroll = root.scrollTop;
		this.hideTip();
		this.ro?.disconnect();
		this.smoothEl = null;
		root.empty();
		root.addClass('tt-stats-page');
		root.addClass('tt-graph-page');

		// top bar: unit tabs on the left, controls on the right
		const top = root.createDiv({ cls: 'tt-stats-top' });
		const tabs = top.createDiv({ cls: 'tt-stats-tabs' });
		const units: [GraphUnit, string][] = [
			['day', 'Day'],
			['week', 'Week'],
			['month', 'Month'],
			['year', 'Year'],
		];
		for (const [u, label] of units) {
			const b = tabs.createEl('button', { text: label, cls: 'tt-pill' });
			if (u === unit) b.addClass('tt-pill-on');
			b.onclick = () => {
				cfg.graphUnit = u; // remembered
				save();
				void this.render();
			};
		}

		const right = top.createDiv({ cls: 'tt-stats-right tt-gr-controls' });

		const sel = right.createEl('select', { cls: 'dropdown tt-gr-select' });
		const saved = cfg.graphRanges[unit];
		const opts = RANGES[unit].includes(saved)
			? RANGES[unit]
			: [saved, ...RANGES[unit]];
		for (const r of opts) {
			const o = sel.createEl('option', {
				text: r === 0 ? 'All time' : `Last ${r} ${unit}s`,
				attr: { value: String(r) },
			});
			if (r === saved) o.selected = true;
		}
		sel.onchange = () => {
			cfg.graphRanges[unit] = Number(sel.value);
			save();
			void this.render();
		};

		this.drawTypeToggle(right);
		if (model)
			this.drawSmoothToggle(right, this.effectiveType(model) === 'line');

		const norm = right.createEl('button', {
			text: 'Normalize',
			cls: 'tt-pill',
		});
		if (cfg.graphNormalize) norm.addClass('tt-pill-on');
		norm.ariaLabel = 'Scale each task to its own busiest period';
		norm.onclick = () => {
			cfg.graphNormalize = !cfg.graphNormalize;
			save();
			void this.render();
		};

		const notesBtn = right.createEl('button', {
			text: 'Notes',
			cls: 'tt-pill',
		});
		if (cfg.graphNotes) notesBtn.addClass('tt-pill-on');
		notesBtn.ariaLabel = 'Show note markers';
		notesBtn.onclick = () => {
			cfg.graphNotes = !cfg.graphNotes;
			save();
			void this.render();
		};

		const exp = right.createEl('button', { cls: 'tt-refresh' });
		setIcon(exp, 'download');
		exp.ariaLabel = 'Export';
		exp.onclick = (ev) => {
			const menu = new Menu();
			menu.addItem((i) =>
				i
					.setTitle('Save as PNG')
					.setIcon('image')
					.onClick(() => void this.exportChart('png')),
			);
			menu.addItem((i) =>
				i
					.setTitle('Save as SVG')
					.setIcon('file-code')
					.onClick(() => void this.exportChart('svg')),
			);
			menu.showAtMouseEvent(ev);
		};

		const refresh = right.createEl('button', { cls: 'tt-refresh' });
		setIcon(refresh, 'refresh-cw');
		refresh.ariaLabel = 'Refresh';
		if (this.spinNext) {
			refresh.addClass('tt-spinning');
			this.spinNext = false;
		}
		refresh.onclick = () => {
			this.spinNext = true;
			this.plugin.store.clearCache(); // re-read the files from disk
			void this.render();
		};

		// legend = the shared task filter (click a task to show or hide it everywhere)
		if (cfg.tasks.length > 0) {
			const legend = root.createDiv({ cls: 'tt-gr-legend' });
			const on = new Set(this.plugin.visibleTasks().map((t) => t.id));
			for (const task of cfg.tasks) {
				const isOn = on.has(task.id);
				const chip = legend.createEl('button', { cls: 'tt-gr-chip' });
				const dot = chip.createSpan({ cls: 'tt-dot tt-gr-dot' });
				if (isOn) {
					dot.style.backgroundColor = task.color;
				} else {
					dot.style.backgroundColor = 'transparent';
					dot.style.boxShadow = `inset 0 0 0 1.5px ${task.color}`;
					chip.addClass('tt-gr-off');
				}
				chip.createSpan({ text: task.name });
				chip.onclick = async () => {
					await this.plugin.toggleTaskFilter(task.id);
					void this.render();
				};
			}
		}

		// window arrows
		if (model) {
			const label = this.rangeLabel(model);
			if (model.all) {
				root.createDiv({ cls: 'tt-hint tt-stats-note', text: label });
			} else {
				const nav = root.createDiv({ cls: 'tt-stats-nav' });
				const prevBtn = nav.createEl('button', { cls: 'tt-nav' });
				setIcon(prevBtn, 'chevron-left');
				prevBtn.ariaLabel = 'Earlier';
				const mid = nav.createDiv({ cls: 'tt-stats-mid' });
				mid.createDiv({ cls: 'tt-stats-period', text: label });
				const nextBtn = nav.createEl('button', { cls: 'tt-nav' });
				setIcon(nextBtn, 'chevron-right');
				nextBtn.ariaLabel = 'Later';

				if (model.canBack)
					prevBtn.onclick = () => this.slide(model, -1);
				else prevBtn.addClass('tt-nav-off');
				if (model.canForward)
					nextBtn.onclick = () => this.slide(model, 1);
				else nextBtn.addClass('tt-nav-off');
			}
		}

		this.wrap = root.createDiv({ cls: 'tt-gr-wrap' });
		this.host = this.wrap.createDiv({ cls: 'tt-gr-chart' });
		this.hint = root.createDiv({ cls: 'tt-hint tt-gr-hint' });

		this.drawChart(prev);
		this.drawHint();

		// redraw the chart when the page is resized
		this.ro = new ResizeObserver(() => {
			if (this.roTimer !== null) window.clearTimeout(this.roTimer);
			this.roTimer = window.setTimeout(() => {
				this.roTimer = null;
				if (
					this.host &&
					Math.floor(this.host.clientWidth) !== this.lastW
				)
					this.drawChart();
			}, 100);
		});
		this.ro.observe(this.host);

		root.scrollTop = scroll;
	}

	// Moves the window by a whole page, earlier or later
	slide(m: Model, dir: 1 | -1) {
		const cfg = this.plugin.settings;
		let end = shiftBucket(m.endB, m.unit, dir * m.span, cfg.weekStartsOn);
		if (dir < 0 && end < m.firstB) end = m.firstB;
		if (end >= m.curB) end = m.curB;
		cfg.graphAnchor = end === m.curB ? '' : end; // remembered; "" means follow today
		void this.plugin.saveSettings();
		void this.render();
	}

	drawTypeToggle(parent: HTMLElement) {
		const cfg = this.plugin.settings;
		const tg = parent.createDiv({ cls: 'tt-toggle' });
		tg.dataset.v = cfg.graphType;
		tg.createSpan({ cls: 'tt-toggle-thumb' });

		const bLine = tg.createEl('button', { cls: 'tt-toggle-btn' });
		const bBar = tg.createEl('button', { cls: 'tt-toggle-btn' });
		lineIcon(bLine);
		barIcon(bBar);
		bLine.ariaLabel = 'Line chart';
		bBar.ariaLabel = 'Bar chart';
		bLine.toggleClass('on', cfg.graphType === 'line');
		bBar.toggleClass('on', cfg.graphType === 'bar');

		const choose = (v: GraphType) => {
			if (cfg.graphType === v) return;
			const prev = this.shown;
			cfg.graphType = v; // remembered
			void this.plugin.saveSettings();
			tg.dataset.v = v; // the highlight slides
			bLine.toggleClass('on', v === 'line');
			bBar.toggleClass('on', v === 'bar');
			this.drawChart(prev); // cross-fades between the two kinds of chart
			this.drawHint();
		};
		bLine.onclick = () => choose('line');
		bBar.onclick = () => choose('bar');
	}

	// Straight segments or a smooth curve. Hidden for bar charts.
	drawSmoothToggle(parent: HTMLElement, visible: boolean) {
		const cfg = this.plugin.settings;
		const tg = parent.createDiv({ cls: 'tt-toggle' });
		tg.dataset.v = cfg.graphSmooth ? 'smooth' : 'straight';
		tg.createSpan({ cls: 'tt-toggle-thumb' });
		if (!visible) tg.addClass('tt-gr-hidden');

		const bStraight = tg.createEl('button', { cls: 'tt-toggle-btn' });
		const bSmooth = tg.createEl('button', { cls: 'tt-toggle-btn' });
		zigzagIcon(bStraight);
		waveIcon(bSmooth);
		bStraight.ariaLabel = 'Straight lines';
		bSmooth.ariaLabel = 'Smooth curve';
		bStraight.toggleClass('on', !cfg.graphSmooth);
		bSmooth.toggleClass('on', cfg.graphSmooth);

		const choose = (smooth: boolean) => {
			if (cfg.graphSmooth === smooth) return;
			const prev = this.shown;
			cfg.graphSmooth = smooth; // remembered
			void this.plugin.saveSettings();
			tg.dataset.v = smooth ? 'smooth' : 'straight'; // the highlight slides
			bStraight.toggleClass('on', !smooth);
			bSmooth.toggleClass('on', smooth);
			this.drawChart(prev); // the line morphs between the two shapes
		};
		bStraight.onclick = () => choose(false);
		bSmooth.onclick = () => choose(true);

		this.smoothEl = tg;
	}

	syncSmooth() {
		this.smoothEl?.toggleClass(
			'tt-gr-hidden',
			!this.model || this.curType !== 'line',
		);
	}

	// ---------- drawing and animating the chart ----------

	cancelAnim() {
		if (this.anim !== null) {
			window.cancelAnimationFrame(this.anim);
			this.anim = null;
		}
	}

	// Draws one frame into the page. A final frame also gets hover and click handling.
	paint(frame: Frame, final: boolean) {
		const host = this.host;
		if (!host) return;
		host.empty();
		const { svg, lay, hover } = buildChart(
			frame.model,
			frame.type,
			this.theme,
			frame.w,
			frame.h,
			null,
			frame.smooth,
		);
		svg.classList.add('tt-gr-svg');
		host.appendChild(svg);
		this.chart = { lay, hover };
		this.shown = frame;
		if (final) this.attachChartEvents(svg, lay);
	}

	// `prev` is what was on screen before; when it differs, the change is animated
	drawChart(prev: Frame | null = null) {
		const host = this.host;
		if (!host) return;
		this.cancelAnim();
		this.hideTip();
		host.empty();
		this.chart = null;

		const model = this.model;
		if (!model) {
			this.shown = null;
			this.syncSmooth();
			host.createDiv({
				cls: 'tt-np-empty',
				text:
					this.plugin.settings.tasks.length === 0
						? 'No tasks yet. Add one from the calendar popup.'
						: 'Nothing logged yet for the selected tasks.',
			});
			return;
		}

		const type = this.effectiveType(model);
		this.curType = type;
		this.syncSmooth();

		const w = Math.floor(host.clientWidth);
		if (w < 120) return; // not visible yet; the resize observer will call this again
		this.lastW = w;

		this.theme = this.readTheme();
		const to: Frame = {
			model,
			type,
			smooth: this.plugin.settings.graphSmooth ? 1 : 0,
			w,
			h: chartHeight(w),
		};

		const canAnimate =
			prev && !reducedMotion() && prev.w === to.w && prev.h === to.h;
		if (prev && canAnimate && !sameFrame(prev, to)) {
			if (prev.type === to.type && canMorph(prev.model, to.model)) {
				this.paint(prev, false); // start exactly where the old chart was
				this.morph(prev, to);
				return;
			}
			this.paint(to, true);
			this.fadeFrom(prev); // different points: cross-fade instead
			return;
		}

		this.paint(to, true);
	}

	// Glides from one frame to the other
	morph(from: Frame, to: Frame) {
		const host = this.host;
		const t0 = performance.now();

		const step = (now: number) => {
			if (!host || !host.isConnected || host !== this.host) {
				this.anim = null;
				return;
			}
			const raw = Math.max(0, Math.min(1, (now - t0) / MORPH_MS));
			if (raw >= 1) {
				this.anim = null;
				this.paint(to, true);
				return;
			}
			const p =
				raw < 0.5
					? 4 * raw * raw * raw
					: 1 - Math.pow(-2 * raw + 2, 3) / 2; // ease in-out
			this.paint(
				{
					model: blend(from.model, to.model, p),
					type: to.type,
					smooth: lerp(from.smooth, to.smooth, p),
					w: to.w,
					h: to.h,
				},
				false,
			);
			this.anim = window.requestAnimationFrame(step);
		};
		this.anim = window.requestAnimationFrame(step);
	}

	// The old chart fades out on top of the new one
	fadeFrom(prev: Frame) {
		const host = this.host;
		if (!host) return;
		const cur = host.querySelector<SVGSVGElement>('svg.tt-gr-svg');
		const old = buildChart(
			prev.model,
			prev.type,
			this.theme,
			prev.w,
			prev.h,
			null,
			prev.smooth,
		).svg;
		old.classList.add('tt-gr-old');

		if (cur) cur.style.opacity = '0';
		host.appendChild(old);
		void host.offsetWidth; // lets the browser draw the starting state first

		const fade = `opacity ${FADE_MS / 1000}s ease`;
		old.style.transition = fade;
		old.style.opacity = '0';
		if (cur) {
			cur.style.transition = fade;
			cur.style.opacity = '1';
		}
		window.setTimeout(() => {
			old.remove();
			if (cur) {
				cur.style.transition = '';
				cur.style.opacity = '';
			}
		}, FADE_MS + 40);
	}

	drawHint() {
		const hint = this.hint;
		const m = this.model;
		if (!hint) return;
		hint.empty();
		if (!m) return;

		const parts: string[] = [];
		if (
			this.plugin.settings.graphType === 'bar' &&
			this.curType === 'line'
		) {
			parts.push('Too many points for bars, so lines are shown.');
		}
		if (m.partial) {
			parts.push(
				this.curType === 'bar'
					? 'The lighter bar is still in progress.'
					: 'The dashed part is still in progress.',
			);
		}
		if (m.normalize) {
			parts.push(
				'Each task is scaled to its own busiest period in this window. Hover for real counts.',
			);
		}
		hint.setText(parts.join(' '));
	}

	// ---------- hover, tap and click ----------

	attachChartEvents(svg: SVGSVGElement, lay: Layout) {
		const locate = (
			e: MouseEvent,
		): { i: number; x: number; y: number } | null => {
			const r = svg.getBoundingClientRect();
			if (r.width === 0) return null;
			const k = lay.w / r.width;
			const x = (e.clientX - r.left) * k;
			const y = (e.clientY - r.top) * k;
			if (x < lay.left || x > lay.left + lay.plotW) return null;
			const i = Math.min(
				lay.n - 1,
				Math.max(0, Math.floor((x - lay.left) / lay.band)),
			);
			return { i, x, y };
		};

		let kind = 'mouse';
		svg.addEventListener('pointerdown', (e: PointerEvent) => {
			kind = e.pointerType;
			if (kind === 'mouse') return;
			const h = locate(e); // touch: a tap pins the card
			if (h) this.showAt(h.i, true);
		});
		svg.addEventListener('pointermove', (e: PointerEvent) => {
			if (e.pointerType === 'mouse') {
				const h = locate(e);
				if (h) this.showAt(h.i, false);
				else this.hideTip();
			} else if (e.buttons) {
				const h = locate(e); // touch: dragging a finger scrubs through the points
				if (h) this.showAt(h.i, true);
			}
		});
		svg.addEventListener('pointerleave', (e: PointerEvent) => {
			if (e.pointerType === 'mouse') this.hideTip();
		});
		svg.addEventListener('click', (e: MouseEvent) => {
			if (kind !== 'mouse') return; // on touch, the card has its own buttons
			const h = locate(e);
			if (!h) return;
			const note = this.noteAt(h.i, h.x, h.y); // a click on a note marker opens that note
			if (note) void this.plugin.openNote(note.task.id, note.date);
			else void this.plugin.openCalendarOn(this.dateAt(h.i));
		});
	}
	// The first day of a bucket, which is what a click on the chart opens on the calendar
	dateAt(i: number): string {
		return this.model?.buckets[i] ?? moment().format('YYYY-MM-DD');
	}

	// The note under a click on the marker strip below the axis, if there is one.
	// With several tasks noted in one bucket, the click picks the marker you hit.
	noteAt(i: number, x: number, y: number): NoteHit | null {
		const m = this.model;
		const lay = this.chart?.lay;
		const hits = m?.notes.get(i);
		if (!m || !lay || !hits || hits.length === 0) return null;
		if (y < lay.top + lay.plotH) return null; // only the strip under the axis counts

		const tasks: Task[] = [];
		for (const h of hits)
			if (!tasks.some((t) => t.id === h.task.id)) tasks.push(h.task);
		const shown = tasks.slice(0, 4);

		const barW = 8; // the same sizes the markers are drawn with
		const gap = 2;
		const total = shown.length * barW + (shown.length - 1) * gap;
		const start = lay.left + (i + 0.5) * lay.band - total / 2;
		const j = Math.min(
			shown.length - 1,
			Math.max(0, Math.floor((x - start) / (barW + gap))),
		);
		const task = shown[j];
		return hits.find((h) => h.task.id === task?.id) ?? hits[0] ?? null;
	}

	hideTip() {
		this.tipEl?.remove();
		this.tipEl = null;
		this.hoverIdx = -1;
		const g = this.chart?.hover;
		if (g) while (g.firstChild) g.removeChild(g.firstChild);
	}

	showAt(i: number, touch: boolean) {
		const ch = this.chart;
		const m = this.model;
		const wrap = this.wrap;
		if (!ch || !m || !wrap) return;
		if (this.hoverIdx === i && this.tipEl) return; // same spot: nothing to do
		this.hoverIdx = i;

		const { lay, hover } = ch;
		while (hover.firstChild) hover.removeChild(hover.firstChild);
		const x = lay.left + (i + 0.5) * lay.band;

		if (this.curType === 'bar') {
			hover.createSvg('rect', {
				attr: {
					x: lay.left + i * lay.band,
					y: lay.top,
					width: lay.band,
					height: lay.plotH,
					fill: this.theme.text,
					opacity: 0.1,
				},
			});
		} else {
			hover.createSvg('line', {
				attr: {
					x1: x,
					x2: x,
					y1: lay.top,
					y2: lay.top + lay.plotH,
					stroke: this.theme.text,
					'stroke-width': 1,
					'stroke-dasharray': '3 3',
					opacity: 0.6,
				},
			});
			for (const s of m.series) {
				const v = s.vals[i];
				if (v === null || v === undefined) continue;
				hover.createSvg('circle', {
					attr: {
						cx: x,
						cy: lay.top + lay.plotH * (1 - v / m.top),
						r: 4.5,
						fill: s.task.color,
						stroke: this.theme.bg,
						'stroke-width': 2,
					},
				});
			}
		}

		this.tipEl?.remove();
		const tip = this.buildTip(i, touch);
		tip.style.left = '0px';
		tip.style.top = '0px';
		wrap.appendChild(tip);

		const tw = tip.offsetWidth;
		let left = x + 14;
		if (left + tw > lay.w - 4) left = x - tw - 14; // flip to the left near the right edge
		tip.style.left = `${Math.max(4, left)}px`;
		tip.style.top = `${lay.top + 4}px`;
		this.tipEl = tip;
	}

	buildTip(i: number, touch: boolean): HTMLElement {
		const m = this.model as Model;
		const wk = this.plugin.settings.weekStartsOn;
		const tip = createDiv({
			cls: touch ? 'tt-gr-tip tt-gr-tip-touch' : 'tt-gr-tip',
		});

		const b = m.buckets[i] ?? '';
		const soFar =
			m.partial && i === m.buckets.length - 1 ? ' · so far' : '';
		tip.createDiv({
			cls: 'tt-gr-tip-head',
			text: fullLabel(b, m.unit, wk) + soFar,
		});

		for (const s of m.series) {
			const raw = s.raw[i];
			const val = s.vals[i];
			const row = tip.createDiv({ cls: 'tt-gr-tip-row' });
			const dot = row.createSpan({ cls: 'tt-dot' });
			dot.style.backgroundColor = s.task.color;
			row.createSpan({ cls: 'tt-gr-tip-name', text: s.task.name });

			let text = '–';
			if (raw !== null && raw !== undefined) {
				text = String(raw);
				if (m.normalize && val !== null && val !== undefined)
					text += ` · ${Math.round(val)}%`;
			}
			row.createSpan({ cls: 'tt-gr-tip-val', text });
		}

		const hits = m.notes.get(i);
		if (hits && hits.length > 0) {
			const box = tip.createDiv({ cls: 'tt-gr-tip-notes' });
			for (const h of hits.slice(0, 3)) {
				const line = box.createDiv({
					cls: touch ? 'tt-gr-tip-note-link' : '',
				});
				line.createSpan({
					cls: 'tt-gr-tip-note-task',
					text: `${h.task.name}: `,
				});
				line.createSpan({ text: plainPreview(h.text, 60) });
				if (touch)
					line.onclick = () =>
						void this.plugin.openNote(h.task.id, h.date); // tap a note to open it
			}
			if (hits.length > 3)
				box.createDiv({ text: `+${hits.length - 3} more` });
		}

		if (touch) {
			const open = tip.createEl('button', {
				text: 'Open on calendar',
				cls: 'tt-gr-tip-open',
			});
			open.setAttribute('data-tt-open-cal', '');
			open.onclick = () =>
				void this.plugin.openCalendarOn(this.dateAt(i));
		}
		return tip;
	}

	// ---------- export ----------

	async exportChart(kind: 'png' | 'svg') {
		const m = this.model;
		if (!m) {
			new Notice('Nothing to export yet.');
			return;
		}

		const theme = this.readTheme();
		const type = this.effectiveType(m);
		const title =
			`Times done per ${m.unit}` +
			(m.normalize ? ' (each task scaled to its own max)' : '') +
			` · ${this.rangeLabel(m)}`;
		const wPx = 960;
		const smooth = this.plugin.settings.graphSmooth ? 1 : 0;
		const { svg } = buildChart(m, type, theme, wPx, 420, { title }, smooth);
		const hPx = Number(svg.getAttribute('height'));
		const xml = new XMLSerializer().serializeToString(svg);

		const adapter = this.app.vault.adapter;
		const base = `${EXPORT_FOLDER}/graph-${m.unit}-${moment().format('YYYY-MM-DD-HHmm')}`;

		try {
			if (!(await adapter.exists(EXPORT_FOLDER)))
				await adapter.mkdir(EXPORT_FOLDER);

			if (kind === 'svg') {
				await adapter.write(
					`${base}.svg`,
					`<?xml version="1.0" encoding="UTF-8"?>\n${xml}`,
				);
				new Notice(`Saved ${base}.svg`);
				return;
			}

			const img = new Image();
			await new Promise<void>((resolve, reject) => {
				img.onload = () => resolve();
				img.onerror = () =>
					reject(new Error('could not draw the image'));
				img.src =
					'data:image/svg+xml;charset=utf-8,' +
					encodeURIComponent(xml);
			});

			const scale = 2; // sharper on high-resolution screens
			const canvas = createEl('canvas');
			canvas.width = wPx * scale;
			canvas.height = hPx * scale;
			const ctx = canvas.getContext('2d');
			if (!ctx) throw new Error('no canvas available');
			ctx.scale(scale, scale);
			ctx.drawImage(img, 0, 0, wPx, hPx);

			const blob = await new Promise<Blob | null>((res) =>
				canvas.toBlob(res, 'image/png'),
			);
			if (!blob) throw new Error('could not make the PNG');
			await adapter.writeBinary(`${base}.png`, await blob.arrayBuffer());
			new Notice(`Saved ${base}.png`);
		} catch (e) {
			console.error('Task Tracker: export failed', e);
			new Notice(
				`Export failed: ${e instanceof Error ? e.message : String(e)}`,
			);
		}
	}
}
