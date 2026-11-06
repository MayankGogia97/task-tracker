import { ItemView, Notice, WorkspaceLeaf, moment, setIcon } from 'obsidian';
import type TaskTrackerPlugin from './main';
import { drawTaskFilter, FilterState } from './filter';
import { Task } from './types';
import {
	DateRange,
	Max,
	Period,
	PeriodStats,
	Streak,
	Streaks,
	Unit,
	dailyCounts,
	firstDate,
	lifetimeStats,
	periodOf,
	periodStats,
	shiftPeriod,
} from './stats';

export const VIEW_TYPE_STATS = 'frequency-calendar-stats';

type Mode = 'all' | Unit;

interface Tile {
	label: string;
	value: string;
	sub?: string | undefined;
	ties?: { text: string; date: string }[] | undefined; // every tied date, shown as chips
	hint?: string[] | undefined; // lines shown on hover / long-press
}

interface Row {
	task: Task;
	subtitle?: string | undefined;
	tiles: Tile[];
	empty: boolean;
}

const MAX_CHIPS = 10; // grid view
const TABLE_CHIPS = 2; // table view

const fmt1 = (n: number) => n.toFixed(1);
const exact = (n: number) => String(Number(n.toFixed(6)));

function weekChip(start: string, withYear: boolean): string {
	const s = moment(start);
	const e = s.clone().add(6, 'days');
	const a = s.format(s.month() === e.month() ? 'D' : 'D MMM');
	return `${a}–${e.format(withYear ? 'D MMM YYYY' : 'D MMM')}`;
}

function maxTile(
	label: string,
	m: Max,
	fmtKey: (k: string) => string,
	toDate: (k: string) => string,
): Tile {
	if (m.value === 0) return { label, value: '–' };
	return {
		label,
		value: String(m.value),
		ties: m.keys.map((k) => ({ text: fmtKey(k), date: toDate(k) })),
	};
}

function gridIcon(parent: HTMLElement) {
	const svg = parent.createSvg('svg', {
		attr: {
			viewBox: '0 0 24 24',
			fill: 'none',
			stroke: 'currentColor',
			'stroke-width': 1.8,
			'stroke-linejoin': 'round',
		},
	});
	const pos: [number, number][] = [
		[3.5, 3.5],
		[13.5, 3.5],
		[3.5, 13.5],
		[13.5, 13.5],
	];
	for (const [x, y] of pos) {
		svg.createSvg('rect', { attr: { x, y, width: 7, height: 7, rx: 1.5 } });
	}
}

function tableIcon(parent: HTMLElement) {
	const svg = parent.createSvg('svg', {
		attr: {
			viewBox: '0 0 24 24',
			fill: 'none',
			stroke: 'currentColor',
			'stroke-width': 1.8,
			'stroke-linejoin': 'round',
		},
	});
	svg.createSvg('rect', {
		attr: { x: 3.5, y: 4.5, width: 17, height: 15, rx: 2 },
	});
	svg.createSvg('path', {
		attr: { d: 'M3.5 9.5h17M3.5 14.5h17M9.5 9.5v10' },
	});
}

export class StatsView extends ItemView {
	plugin: TaskTrackerPlugin;
	mode: Mode = 'month';
	anchor: string = moment().format('YYYY-MM-DD'); // any day inside the period on screen
	filterState: FilterState = { open: false };
	rows: Row[] = [];
	body!: HTMLElement;
	renderId = 0;
	spinNext = false; // set by the refresh button, so the icon spins once after redrawing
	tip: HTMLElement | null = null;
	tipTimer: number | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: TaskTrackerPlugin) {
		super(leaf);
		this.plugin = plugin;
		this.mode = plugin.settings.statsMode; // reopen on the last tab you used
		if (plugin.settings.statsAnchor)
			this.anchor = plugin.settings.statsAnchor; // and the period you were on
	}

	getViewType() {
		return VIEW_TYPE_STATS;
	}

	getDisplayText() {
		return 'Task stats';
	}

	getIcon() {
		return 'bar-chart-3';
	}

	async onOpen() {
		this.plugin.store.clearCache();
		// Refresh whenever you come back to this tab (counts or filter may have changed)
		this.registerEvent(
			this.app.workspace.on('active-leaf-change', (leaf) => {
				if (leaf === this.leaf) {
					this.plugin.store.clearCache();
					void this.render();
				}
			}),
		);
		await this.render();
	}

	async onClose() {
		this.hideTip();
	}

	// ---------- building the numbers ----------

	day(d: string): string {
		return moment(d).format('D MMM YYYY');
	}

	tiles(mode: Mode, s: PeriodStats, st?: Streaks): Tile[] {
		const y = mode === 'all'; // show years in dates only on the All tab
		const dayFmt = y ? 'D MMM YYYY' : 'D MMM';
		const long = mode === 'year' || mode === 'all';

		const tiles: Tile[] = [
			{ label: 'Total', value: String(s.total) },
			{
				label: 'Days active',
				value: String(s.daysActive),
				sub: `of ${s.windowDays} ${s.windowDays === 1 ? 'day' : 'days'}`,
			},
			{
				label: 'Per day',
				value: fmt1(s.perDay),
				hint: [`Exact: ${exact(s.perDay)}`],
			},
		];

		if (mode !== 'week') {
			tiles.push({
				label: 'Per week',
				value: fmt1(s.perWeekAll),
				sub: `active ${fmt1(s.perWeekActive)}`,
				hint: [
					`Exact: ${exact(s.perWeekAll)}`,
					`Active weeks only: ${exact(s.perWeekActive)}`,
				],
			});
		}
		if (long) {
			tiles.push({
				label: 'Per month',
				value: fmt1(s.perMonthAll),
				sub: `active ${fmt1(s.perMonthActive)}`,
				hint: [
					`Exact: ${exact(s.perMonthAll)}`,
					`Active months only: ${exact(s.perMonthActive)}`,
				],
			});
		}

		// a tie that starts before the period (a week that straddles it) opens on the period's first day
		const clamp = (d: string) => (d < s.period.start ? s.period.start : d);

		tiles.push(
			maxTile(
				'Max day',
				s.maxDay,
				(k) => moment(k).format(dayFmt),
				(k) => k,
			),
		);
		if (mode !== 'week') {
			tiles.push(
				maxTile('Max week', s.maxWeek, (k) => weekChip(k, y), clamp),
			);
		}
		if (long) {
			tiles.push(
				maxTile(
					'Max month',
					s.maxMonth,
					(k) => moment(`${k}-01`).format(y ? 'MMM YYYY' : 'MMM'),
					(k) => clamp(`${k}-01`),
				),
			);
		}

		if (st) {
			tiles.push({
				label: 'Daily streak',
				value: String(st.daily.current),
				sub: `longest ${st.daily.longest}`,
				hint: this.streakHint('day', st.daily),
			});
			tiles.push({
				label: 'Weekly streak',
				value: String(st.weekly.current),
				sub: `longest ${st.weekly.longest}`,
				hint: this.streakHint('week', st.weekly),
			});
		}
		return tiles;
	}

	buildRow(
		task: Task,
		counts: Map<string, number>,
		period: Period | null,
		unit: Unit | null,
		today: string,
		weekStartsOn: number,
	): Row {
		if (counts.size === 0) return { task, tiles: [], empty: true };

		if (!unit || !period) {
			const s = lifetimeStats(
				counts,
				task.createdAt,
				today,
				weekStartsOn,
			);
			if (!s) return { task, tiles: [], empty: true };
			const end = s.endIsToday ? 'Today' : this.day(s.lastRecord);
			return {
				task,
				subtitle: `${this.day(s.inception)} – ${end}`,
				tiles: this.tiles('all', s, s.streaks),
				empty: false,
			};
		}

		const s = periodStats(counts, period, today, weekStartsOn);
		const first = firstDate(counts);
		const subtitle =
			first && period.end < first
				? "Before this task's first entry"
				: undefined;
		return { task, subtitle, tiles: this.tiles(unit, s), empty: false };
	}

	periodLabel(unit: Unit, p: Period): string {
		if (unit === 'year') return moment(p.start).format('YYYY');
		if (unit === 'month') return moment(p.start).format('MMMM YYYY');
		return `${moment(p.start).format('D MMM')} – ${moment(p.end).format('D MMM YYYY')}`;
	}

	streakHint(unit: 'day' | 'week', s: Streak): string[] | undefined {
		if (s.longest === 0) return undefined;
		const today = moment().format('YYYY-MM-DD');

		const word = (n: number) => `${n} ${unit}${n === 1 ? '' : 's'}`;
		const range = (r: DateRange) => {
			const end = r.end >= today ? 'Today' : this.day(r.end);
			return `${this.day(r.start)} – ${end}`;
		};

		const MAX_LINES = 10;
		const lines = [`Longest: ${word(s.longest)}`];
		for (const r of s.longestRanges.slice(0, MAX_LINES))
			lines.push(range(r));
		if (s.longestRanges.length > MAX_LINES) {
			lines.push(`+${s.longestRanges.length - MAX_LINES} more`);
		}

		if (s.currentRange && s.current > 0) {
			lines.push(`Current: ${word(s.current)}`);
			lines.push(range(s.currentRange));
		}
		return lines;
	}

	// Hover (desktop) shows a themed tooltip; press-and-hold (touch) shows a notice
	attachHint(el: HTMLElement, lines: string[]) {
		el.addClass('tt-has-hint');
		el.setAttribute('aria-description', lines.join('. ')); // read by screen readers, no popup

		let pressTimer: number | null = null;
		const cancelPress = () => {
			if (pressTimer !== null) {
				window.clearTimeout(pressTimer);
				pressTimer = null;
			}
		};

		// Desktop: short delay so the tooltip doesn't flash while the mouse passes over
		el.addEventListener('pointerenter', (e: PointerEvent) => {
			if (e.pointerType !== 'mouse') return;
			this.hideTip();
			this.tipTimer = window.setTimeout(
				() => this.showTip(el, lines),
				250,
			);
		});
		el.addEventListener('pointerleave', () => {
			cancelPress();
			this.hideTip();
		});

		// Touch: 0.5 s press
		el.addEventListener('pointerdown', (e: PointerEvent) => {
			if (e.pointerType === 'mouse') {
				this.hideTip();
				return;
			}
			cancelPress();
			pressTimer = window.setTimeout(() => {
				pressTimer = null;
				const frag = document.createDocumentFragment();
				for (const l of lines) frag.appendChild(createDiv({ text: l }));
				new Notice(frag, 8000);
			}, 500);
		});
		el.addEventListener('pointerup', cancelPress);
		el.addEventListener('pointercancel', cancelPress); // scrolling cancels the press
		el.addEventListener('contextmenu', (e) => e.preventDefault()); // Android long-press menu
	}

	showTip(el: HTMLElement, lines: string[]) {
		this.hideTip();
		const tip = document.body.createDiv({ cls: 'tt-tooltip' });
		for (const l of lines) {
			tip.createDiv({
				text: l,
				cls: /^(Longest|Current|Exact):/.test(l)
					? 'tt-tooltip-head'
					: 'tt-tooltip-line',
			});
		}

		// Under the tile, or above it if there's no room; kept inside the window
		const r = el.getBoundingClientRect();
		const w = tip.offsetWidth;
		const h = tip.offsetHeight;
		let top = r.bottom + 6;
		if (top + h > window.innerHeight - 8) top = r.top - h - 6;
		const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
		tip.style.left = `${left}px`;
		tip.style.top = `${Math.max(8, top)}px`;
		this.tip = tip;
	}

	hideTip() {
		if (this.tipTimer !== null) {
			window.clearTimeout(this.tipTimer);
			this.tipTimer = null;
		}
		this.tip?.remove();
		this.tip = null;
	}

	// ---------- drawing ----------

	async render() {
		const id = ++this.renderId;
		this.hideTip();
		const entries = await this.plugin.store.loadAll();
		if (id !== this.renderId) return; // a newer render started while loading

		const wk = this.plugin.settings.weekStartsOn;
		const today = moment().format('YYYY-MM-DD');
		const visible = this.plugin.visibleTasks();

		const countsByTask = new Map<string, Map<string, number>>();
		let minFirst: string | undefined;
		for (const t of visible) {
			const c = dailyCounts(entries, t.id);
			countsByTask.set(t.id, c);
			const f = firstDate(c);
			if (f && (!minFirst || f < minFirst)) minFirst = f;
		}

		const unit: Unit | null = this.mode === 'all' ? null : this.mode;
		let period: Period | null = null;
		let atStart = true;
		let atEnd = true;
		if (unit) {
			if (this.anchor > today) this.anchor = today;
			if (minFirst && this.anchor < minFirst) this.anchor = minFirst;
			period = periodOf(this.anchor, unit, wk);
			atStart =
				!minFirst || period.start <= periodOf(minFirst, unit, wk).start;
			atEnd = period.start >= periodOf(today, unit, wk).start;
			// remember the period; the current one is stored as "follow today"
			const keep =
				period.start <= today && today <= period.end ? '' : this.anchor;
			if (this.plugin.settings.statsAnchor !== keep) {
				this.plugin.settings.statsAnchor = keep;
				void this.plugin.saveSettings();
			}
		}

		this.rows = visible.map((task) =>
			this.buildRow(
				task,
				countsByTask.get(task.id) ?? new Map<string, number>(),
				period,
				unit,
				today,
				wk,
			),
		);

		const root = this.contentEl;
		root.empty();
		root.addClass('tt-stats-page');

		// Top bar: period tabs + view toggle
		const top = root.createDiv({ cls: 'tt-stats-top' });
		const tabs = top.createDiv({ cls: 'tt-stats-tabs' });
		const modes: [Mode, string][] = [
			['all', 'All'],
			['week', 'Week'],
			['month', 'Month'],
			['year', 'Year'],
		];
		for (const [m, label] of modes) {
			const b = tabs.createEl('button', { text: label, cls: 'tt-pill' });
			if (m === this.mode) b.addClass('tt-pill-on');
			b.onclick = () => {
				this.mode = m;
				this.plugin.settings.statsMode = m; // remembered for next time
				void this.plugin.saveSettings();
				void this.render();
			};
		}
		const right = top.createDiv({ cls: 'tt-stats-right' });

		const refresh = right.createEl('button', { cls: 'tt-refresh' });
		setIcon(refresh, 'refresh-cw');
		refresh.ariaLabel = 'Refresh';
		refresh.title = 'Refresh';
		if (this.spinNext) {
			refresh.addClass('tt-spinning');
			this.spinNext = false;
		}
		refresh.onclick = () => {
			this.spinNext = true;
			this.plugin.store.clearCache(); // re-read the files from disk
			void this.render();
		};

		const graphBtn = right.createEl('button', { cls: 'tt-refresh' });
		setIcon(graphBtn, 'trending-up');
		graphBtn.ariaLabel = 'Graph';
		graphBtn.onclick = () => {
			void this.plugin.openGraph();
		};

		this.drawToggle(right);

		// Shared task filter
		const filterWrap = root.createDiv({ cls: 'tt-stats-filter' });
		drawTaskFilter(
			this.plugin,
			filterWrap,
			this.filterState,
			() => void this.render(),
		);

		// Period arrows
		if (unit && period) {
			const nav = root.createDiv({ cls: 'tt-stats-nav' });
			const prev = nav.createEl('button', { cls: 'tt-nav' });
			setIcon(prev, 'chevron-left');
			prev.ariaLabel = 'Previous period';
			const mid = nav.createDiv({ cls: 'tt-stats-mid' });
			mid.createDiv({
				cls: 'tt-stats-period',
				text: this.periodLabel(unit, period),
			});
			if (period.end >= today) {
				mid.createDiv({
					cls: 'tt-hint',
					text: 'In progress: averages use days so far',
				});
			}
			const next = nav.createEl('button', { cls: 'tt-nav' });
			setIcon(next, 'chevron-right');
			next.ariaLabel = 'Next period';

			if (atStart) prev.addClass('tt-nav-off');
			else {
				prev.onclick = () => {
					this.anchor = shiftPeriod(period, unit, -1, wk).start;
					void this.render();
				};
			}
			if (atEnd) next.addClass('tt-nav-off');
			else {
				next.onclick = () => {
					this.anchor = shiftPeriod(period, unit, 1, wk).start;
					void this.render();
				};
			}
		} else {
			root.createDiv({
				cls: 'tt-hint tt-stats-note',
				text: "Whole history: from each task's first entry to its last record",
			});
		}

		this.body = root.createDiv({ cls: 'tt-stats-body tt-fade' });
		this.drawBody();
	}

	drawToggle(parent: HTMLElement) {
		const tg = parent.createDiv({ cls: 'tt-toggle' });
		tg.dataset.v = this.plugin.settings.statsView;
		tg.createSpan({ cls: 'tt-toggle-thumb' });

		const bGrid = tg.createEl('button', { cls: 'tt-toggle-btn' });
		const bTable = tg.createEl('button', { cls: 'tt-toggle-btn' });
		gridIcon(bGrid);
		tableIcon(bTable);
		bGrid.ariaLabel = 'Grid view';
		bGrid.title = 'Grid view';
		bTable.ariaLabel = 'Table view';
		bTable.title = 'Table view';
		bGrid.toggleClass('on', this.plugin.settings.statsView === 'grid');
		bTable.toggleClass('on', this.plugin.settings.statsView === 'table');

		const choose = (v: 'grid' | 'table') => {
			if (this.plugin.settings.statsView === v) return;
			this.plugin.settings.statsView = v;
			void this.plugin.saveSettings();

			// The icons and sliding highlight animate via CSS; the content fades out, swaps, fades in
			tg.dataset.v = v;
			bGrid.toggleClass('on', v === 'grid');
			bTable.toggleClass('on', v === 'table');
			this.body.addClass('tt-fading');
			window.setTimeout(() => {
				this.drawBody();
				this.body.removeClass('tt-fading');
			}, 150);
		};
		bGrid.onclick = () => choose('grid');
		bTable.onclick = () => choose('table');
	}

	drawBody() {
		this.hideTip();
		const body = this.body;
		body.empty();
		if (this.rows.length === 0) {
			body.createDiv({
				cls: 'tt-hint',
				text: 'No tasks yet. Add one from the calendar popup.',
			});
			return;
		}
		if (this.plugin.settings.statsView === 'table') this.drawTable(body);
		else this.drawCards(body);
	}

	drawChips(
		parent: HTMLElement,
		items: { text: string; date: string }[],
		cap: number,
	) {
		const wrap = parent.createDiv({ cls: 'tt-chips' });
		for (const it of items.slice(0, cap)) {
			const chip = wrap.createSpan({
				cls: 'tt-chip tt-chip-link',
				text: it.text,
			});
			chip.setAttribute('role', 'button');
			chip.setAttribute('data-tt-open-cal', ''); // an already-open popup moves instead of closing
			chip.onclick = () => void this.plugin.openCalendarOn(it.date);
		}
		if (items.length > cap) {
			const more = wrap.createSpan({
				cls: 'tt-chip tt-chip-more',
				text: `+${items.length - cap} more`,
			});
			more.title = items
				.slice(cap)
				.map((i) => i.text)
				.join(', ');
		}
	}

	drawCards(body: HTMLElement) {
		const grid = body.createDiv({ cls: 'tt-cards' });
		for (const row of this.rows) {
			const card = grid.createDiv({ cls: 'tt-card' });
			const head = card.createDiv({ cls: 'tt-card-head' });
			const dot = head.createSpan({ cls: 'tt-dot' });
			dot.style.backgroundColor = row.task.color;
			head.createSpan({ cls: 'tt-card-name', text: row.task.name });
			if (row.subtitle)
				card.createDiv({ cls: 'tt-card-sub', text: row.subtitle });

			if (row.empty) {
				card.createDiv({ cls: 'tt-hint', text: 'No entries yet.' });
				continue;
			}

			const tiles = card.createDiv({ cls: 'tt-tiles' });
			for (const t of row.tiles) {
				const tile = tiles.createDiv({ cls: 'tt-tile' });
				if (t.ties) tile.addClass('tt-tile-wide');
				tile.createDiv({ cls: 'tt-tile-k', text: t.label });
				tile.createDiv({ cls: 'tt-tile-v', text: t.value });
				if (t.sub) tile.createDiv({ cls: 'tt-tile-d', text: t.sub });
				if (t.ties) this.drawChips(tile, t.ties, MAX_CHIPS);
				if (t.hint) this.attachHint(tile, t.hint);
			}
		}
	}

	drawTable(body: HTMLElement) {
		const scroll = body.createDiv({ cls: 'tt-scroll' });
		const table = scroll.createEl('table', { cls: 'tt-table' });

		const labels =
			this.rows.find((r) => !r.empty)?.tiles.map((t) => t.label) ?? [];
		const head = table.createEl('thead').createEl('tr');
		head.createEl('th', { text: 'Task' });
		for (const l of labels) head.createEl('th', { text: l });

		const tbody = table.createEl('tbody');
		for (const row of this.rows) {
			const tr = tbody.createEl('tr');

			const first = tr.createEl('td');
			const dot = first.createSpan({ cls: 'tt-dot tt-dot-gap' });
			dot.style.backgroundColor = row.task.color;
			first.createSpan({ text: row.task.name });
			if (row.subtitle)
				first.createDiv({ cls: 'tt-card-sub', text: row.subtitle });

			if (row.empty) {
				const td = tr.createEl('td', {
					text: 'No entries yet',
					cls: 'tt-hint',
				});
				td.colSpan = Math.max(labels.length, 1);
				continue;
			}

			for (const t of row.tiles) {
				const td = tr.createEl('td');
				td.createSpan({ text: t.value });
				if (t.sub) td.createDiv({ cls: 'tt-tile-d', text: t.sub });
				if (t.ties) {
					this.drawChips(td, t.ties, TABLE_CHIPS);
					td.title = t.ties.map((x) => x.text).join(', '); // full list on hover
				}
				if (t.hint) this.attachHint(td, t.hint);
			}
		}
	}
}
