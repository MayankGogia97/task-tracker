import {
	Component,
	ItemView,
	MarkdownRenderer,
	WorkspaceLeaf,
	moment,
	setIcon,
} from 'obsidian';
import type TaskTrackerPlugin from './main';
import { drawTaskFilter } from './filter';
import type { FilterState } from './filter';
import { periodOf, shiftPeriod } from './stats';
import type { Period, Unit } from './stats';
import type { Note, StatsMode, Task } from './types';
import { notesIconId } from './notes';
import { bindSaveShortcut } from './keys';

export const VIEW_TYPE_NOTES = 'frequency-calendar-notes';

interface Entry {
	task: Task;
	note: Note;
}

export class NotesView extends ItemView {
	plugin: TaskTrackerPlugin;
	filterState: FilterState = { open: false };
	editing: { taskId: string; date: string } | null = null;
	renderId = 0;
	spinNext = false;
	mdComp: Component | null = null;
	searchTimer: number | null = null;
	list: HTMLElement | null = null;
	focusKey: string | null = null; // a note to scroll to and highlight after the next draw
	popScope: (() => void) | null = null; // releases the Ctrl+Enter key scope of the open editor

	// what the last render worked out, so searching can redraw only the list
	all: Entry[] = [];
	period: Period | null = null;
	order = new Map<string, number>();

	constructor(leaf: WorkspaceLeaf, plugin: TaskTrackerPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType() {
		return VIEW_TYPE_NOTES;
	}

	getDisplayText() {
		return 'Notes';
	}

	getIcon() {
		return notesIconId();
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
		const pending = this.plugin.pendingNote; // the graph asked for a note before this page existed
		if (pending) {
			this.plugin.pendingNote = null;
			this.prepareFocus(pending.taskId, pending.date);
		}
		await this.render();
	}

	// Makes sure the note can be seen: the period must contain it and no search may hide it
	prepareFocus(taskId: string, date: string) {
		const cfg = this.plugin.settings;
		const today = moment().format('YYYY-MM-DD');
		cfg.notesSearch = '';
		if (cfg.notesMode !== 'all') {
			const p = periodOf(date, cfg.notesMode as Unit, cfg.weekStartsOn);
			cfg.notesAnchor = p.start <= today && today <= p.end ? '' : date;
		}
		void this.plugin.saveSettings();
		this.focusKey = `${taskId}|${date}`;
	}

	// Called when something else (the graph) wants one note on screen
	focus(taskId: string, date: string) {
		this.prepareFocus(taskId, date);
		void this.render();
	}

	// Scrolls to the note and highlights it briefly
	revealFocus() {
		const key = this.focusKey;
		this.focusKey = null;
		if (!key || !this.list) return;
		const el = this.list.querySelector<HTMLElement>(
			`[data-key="${CSS.escape(key)}"]`,
		);
		if (!el) return;
		el.scrollIntoView({ block: 'center' });
		el.addClass('tt-np-flash');
		window.setTimeout(() => el.removeClass('tt-np-flash'), 1800);
	}

	async onClose() {
		if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
		if (this.mdComp) {
			this.removeChild(this.mdComp);
			this.mdComp = null;
		}
	}

	periodLabel(unit: Unit, p: Period): string {
		if (unit === 'year') return moment(p.start).format('YYYY');
		if (unit === 'month') return moment(p.start).format('MMMM YYYY');
		return `${moment(p.start).format('D MMM')} – ${moment(p.end).format('D MMM YYYY')}`;
	}

	// Remembers which period you're on. The current period is stored as "follow today".
	go(date: string, unit: Unit) {
		const today = moment().format('YYYY-MM-DD');
		const p = periodOf(date, unit, this.plugin.settings.weekStartsOn);
		this.plugin.settings.notesAnchor =
			p.start <= today && today <= p.end ? '' : date;
		void this.plugin.saveSettings();
		void this.render();
	}

	releaseScope() {
		this.popScope?.();
		this.popScope = null;
	}

	async render() {
		this.releaseScope();
		const id = ++this.renderId;
		const notes = await this.plugin.store.loadAllNotes();
		if (id !== this.renderId) return; // a newer render started while loading

		const cfg = this.plugin.settings;
		const wk = cfg.weekStartsOn;
		const today = moment().format('YYYY-MM-DD');

		// only notes of tasks ticked in the shared filter
		const visible = this.plugin.visibleTasks();
		this.order = new Map(visible.map((t, i) => [t.id, i]));
		const byId = new Map(visible.map((t) => [t.id, t]));
		this.all = [];
		for (const n of notes) {
			const task = byId.get(n.taskId);
			if (task) this.all.push({ task, note: n });
		}

		let minDate: string | undefined;
		let maxDate = today;
		for (const e of this.all) {
			if (!minDate || e.note.date < minDate) minDate = e.note.date;
			if (e.note.date > maxDate) maxDate = e.note.date;
		}

		const mode: StatsMode = cfg.notesMode;
		const unit: Unit | null = mode === 'all' ? null : mode;
		let atStart = true;
		let atEnd = true;
		this.period = null;
		if (unit) {
			let anchor = cfg.notesAnchor === '' ? today : cfg.notesAnchor;
			if (anchor > maxDate) anchor = maxDate;
			if (minDate && anchor < minDate) anchor = minDate;
			this.period = periodOf(anchor, unit, wk);
			atStart =
				!minDate ||
				this.period.start <= periodOf(minDate, unit, wk).start;
			atEnd = this.period.start >= periodOf(maxDate, unit, wk).start;
		}

		const root = this.contentEl;
		const scroll = root.scrollTop; // keep your place when the page redraws
		root.empty();
		root.addClass('tt-stats-page');
		root.addClass('tt-notes-page');

		// Top bar: period tabs and refresh
		const top = root.createDiv({ cls: 'tt-stats-top' });
		const tabs = top.createDiv({ cls: 'tt-stats-tabs' });
		const modes: [StatsMode, string][] = [
			['all', 'All'],
			['week', 'Week'],
			['month', 'Month'],
			['year', 'Year'],
		];
		for (const [m, label] of modes) {
			const b = tabs.createEl('button', { text: label, cls: 'tt-pill' });
			if (m === mode) b.addClass('tt-pill-on');
			b.onclick = () => {
				cfg.notesMode = m; // remembered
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

		// Shared task filter
		const filterWrap = root.createDiv({ cls: 'tt-stats-filter' });
		drawTaskFilter(
			this.plugin,
			filterWrap,
			this.filterState,
			() => void this.render(),
		);

		// Search
		const search = root.createEl('input', {
			type: 'search',
			cls: 'tt-np-search',
			placeholder: 'Search notes…',
		});
		search.value = cfg.notesSearch;
		search.addEventListener('input', () => {
			if (this.searchTimer !== null)
				window.clearTimeout(this.searchTimer);
			this.searchTimer = window.setTimeout(() => {
				this.searchTimer = null;
				cfg.notesSearch = search.value; // remembered
				void this.plugin.saveSettings();
				this.drawList();
			}, 250);
		});

		// Period arrows
		const period = this.period;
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
			const next = nav.createEl('button', { cls: 'tt-nav' });
			setIcon(next, 'chevron-right');
			next.ariaLabel = 'Next period';

			if (atStart) prev.addClass('tt-nav-off');
			else
				prev.onclick = () =>
					this.go(shiftPeriod(period, unit, -1, wk).start, unit);
			if (atEnd) next.addClass('tt-nav-off');
			else
				next.onclick = () =>
					this.go(shiftPeriod(period, unit, 1, wk).start, unit);
		}

		this.list = root.createDiv({ cls: 'tt-np-list' });
		this.drawList();
		root.scrollTop = scroll;
		this.revealFocus();
	}

	// The notes themselves, newest first, grouped by month and day
	drawList() {
		const list = this.list;
		if (!list) return;
		list.empty();

		if (this.mdComp) this.removeChild(this.mdComp);
		const comp = this.addChild(new Component());
		this.mdComp = comp;

		if (this.all.length === 0) {
			list.createDiv({
				cls: 'tt-np-empty',
				text: 'No notes yet. Add one from a day in the calendar.',
			});
			return;
		}

		let entries = this.all;
		const p = this.period;
		if (p)
			entries = entries.filter(
				(e) => e.note.date >= p.start && e.note.date <= p.end,
			);

		const q = this.plugin.settings.notesSearch.trim().toLowerCase();
		if (q) {
			const words = q.split(/\s+/);
			entries = entries.filter((e) => {
				const hay = `${e.task.name} ${e.note.text}`.toLowerCase();
				return words.every((w) => hay.includes(w));
			});
		}

		entries = [...entries].sort(
			(a, b) =>
				b.note.date.localeCompare(a.note.date) ||
				(this.order.get(a.task.id) ?? 0) -
					(this.order.get(b.task.id) ?? 0),
		);

		if (entries.length === 0) {
			list.createDiv({ cls: 'tt-np-empty', text: 'No notes match.' });
			return;
		}

		let curMonth = '';
		let curDay = '';
		for (const e of entries) {
			const m = e.note.date.slice(0, 7);
			if (m !== curMonth) {
				curMonth = m;
				curDay = '';
				list.createDiv({
					cls: 'tt-np-month',
					text: moment(`${m}-01`).format('MMMM YYYY'),
				});
			}
			if (e.note.date !== curDay) {
				curDay = e.note.date;
				list.createDiv({
					cls: 'tt-np-day',
					text: moment(e.note.date).format('dddd, D MMMM'),
				});
			}
			this.drawEntry(list, e, comp);
		}
	}

	drawEntry(parent: HTMLElement, e: Entry, comp: Component) {
		const card = parent.createDiv({ cls: 'tt-np-entry' });
		card.setAttribute('data-key', `${e.task.id}|${e.note.date}`);

		const head = card.createDiv({ cls: 'tt-np-head' });
		const dot = head.createSpan({ cls: 'tt-dot' });
		dot.style.backgroundColor = e.task.color;
		head.createSpan({ cls: 'tt-np-task', text: e.task.name });

		const open = head.createEl('button', { cls: 'tt-np-btn' });
		setIcon(open, 'calendar-days');
		open.ariaLabel = 'Open on calendar';
		open.setAttribute('data-tt-open-cal', ''); // keeps an already-open popup from closing
		open.onclick = () => void this.plugin.openCalendarOn(e.note.date);

		const isEditing =
			this.editing !== null &&
			this.editing.taskId === e.task.id &&
			this.editing.date === e.note.date;

		// Reading: rendered Markdown. Click the text to edit.
		if (!isEditing) {
			const md = card.createDiv({ cls: 'tt-np-md' });
			void MarkdownRenderer.render(this.app, e.note.text, md, '', comp);

			md.addEventListener('click', (ev) => {
				const el = ev.target as HTMLElement;

				// links do their own thing and never start an edit
				const link = el.closest('a');
				if (link) {
					const href = link.getAttribute('data-href');
					if (link.classList.contains('internal-link') && href) {
						ev.preventDefault();
						void this.app.workspace.openLinkText(href, '', 'tab');
					}
					return;
				}
				if (el.closest('input, button')) return; // checkboxes, buttons
				if ((window.getSelection()?.toString() ?? '').length > 0)
					return; // selecting text

				this.editing = { taskId: e.task.id, date: e.note.date };
				void this.render();
			});
			return;
		}

		// Editing: plain text box. Clicking away saves, Esc discards.
		const ta = card.createEl('textarea', {
			cls: 'tt-np-input',
			attr: { rows: '5' },
		});
		ta.value = e.note.text;

		let done = false;
		const commit = async () => {
			if (done) return;
			done = true;
			this.editing = null;
			const text =
				ta.value.trim() === '' ? '' : ta.value.replace(/\s+$/, '');
			if (text !== e.note.text) {
				await this.plugin.store.saveNote(e.task.id, e.note.date, text); // empty deletes
			}
			await this.render();
		};
		const cancel = () => {
			if (done) return;
			done = true;
			this.editing = null;
			void this.render();
		};

		ta.addEventListener('blur', () => void commit());
		ta.addEventListener('keydown', (ev) => {
			if (ev.key === 'Escape') {
				ev.preventDefault();
				cancel();
			} else if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
				ev.preventDefault();
				void commit();
			}
		});
		// Ctrl/Cmd+Enter saves and closes, even when Obsidian has its own hotkey for it
		this.popScope = bindSaveShortcut(this.app, ta, () => void commit());

		const actions = card.createDiv({ cls: 'tt-np-actions' });
		actions.createSpan({
			cls: 'tt-np-hint',
			text: 'Ctrl/Cmd+Enter to save',
		});

		const cancelBtn = actions.createEl('button', {
			cls: 'tt-np-ib tt-np-cancel',
		});
		setIcon(cancelBtn, 'x');
		cancelBtn.ariaLabel = 'Discard';
		const saveBtn = actions.createEl('button', {
			cls: 'tt-np-ib tt-np-save',
		});
		setIcon(saveBtn, 'check');
		saveBtn.ariaLabel = 'Save note';

		// pressing a button must not blur the text box first
		for (const b of [cancelBtn, saveBtn]) {
			b.addEventListener('pointerdown', (ev) => ev.preventDefault());
		}
		cancelBtn.onclick = cancel;
		saveBtn.onclick = () => void commit();

		window.requestAnimationFrame(() => {
			ta.focus();
			ta.setSelectionRange(ta.value.length, ta.value.length);
			ta.scrollIntoView({ block: 'nearest' });
		});
	}
}
