import {
	App,
	Component,
	MarkdownRenderer,
	Modal,
	Platform,
	moment,
	setIcon,
	getIconIds,
	Notice,
} from 'obsidian';
import type TaskTrackerPlugin from './main';
import { drawTaskFilter } from './filter';
import { notesIconId, plainPreview } from './notes';
import { Tooltips } from './tooltip';
import type { TipLine } from './tooltip';
import { COLORS } from './types';
import type { Task } from './types';
import { loadSize, saveSize } from './size';
import { bindSaveShortcut } from './keys';

interface Change {
	taskId: string;
	date: string;
	count: number;
}

interface UndoStep {
	taskId: string;
	date: string;
	before: number; // count before this step
	after: number; // count after it
}

const MAX_UNDO = 5;
const SCROLL_PAUSE_MS = 1000;
const clampCount = (n: number) => Math.min(9999, Math.max(0, Math.floor(n)));
const reducedMotion = () =>
	window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// One marker per task per day: dot = count, ring = note, dot inside the ring = both.
// Ring and dot use the same centre and size in every state. A dot on its own gets a
// narrow box and a ring a wider one, so dots sit close together and notes add width.
function drawMarker(
	parent: HTMLElement,
	color: string,
	hasCount: boolean,
	hasNote: boolean,
) {
	const svg = parent.createSvg('svg', {
		attr: { viewBox: hasNote ? '1 1 12 12' : '4 4 6 6' },
	});
	svg.classList.add('tt-mark', hasNote ? 'tt-mark-ring' : 'tt-mark-dot');

	if (hasNote) {
		svg.createSvg('circle', {
			attr: {
				cx: 7,
				cy: 7,
				r: 5.2,
				fill: 'none',
				stroke: color,
				'stroke-width': 1.1,
			},
		});
	}
	if (hasCount) {
		svg.createSvg('circle', {
			attr: { cx: 7, cy: 7, r: 2.6, fill: color },
		});
	}
}

// The "return" arrow: a wide, short reversed C with the arrowhead at the bottom
function drawReturnIcon(parent: HTMLElement) {
	const svg = parent.createSvg('svg', {
		attr: {
			viewBox: '0 0 24 24',
			fill: 'none',
			stroke: 'currentColor',
			'stroke-width': 2,
			'stroke-linecap': 'round',
			'stroke-linejoin': 'round',
		},
	});
	svg.createSvg('path', { attr: { d: 'M5 6h10a4 4 0 0 1 0 8H5' } });
	svg.createSvg('path', { attr: { d: 'M8 11l-3 3 3 3' } });
}

export class CalendarPopup {
	plugin: TaskTrackerPlugin;
	anchor: HTMLElement | null;
	onClosed: () => void;
	el: HTMLDivElement;
	month: moment.Moment;
	selected: string; // the day shown in the panel, "2026-10-26"

	focusNewTask = false;
	editingTaskId: string | null = null;
	filterState = { open: false };
	mode: 'days' | 'months' | 'years' = 'days';
	pickerYear = 0;
	decadeStart = 0;

	cache = new Map<string, Map<string, number>>(); // saved counts, per month
	pending = new Map<string, Change>(); // unsaved count drafts
	closed = false;
	lastWheel = 0;

	// undo (counts only)
	undoStack: UndoStep[] = [];
	openStep: UndoStep | null = null; // the scroll step that's still collecting ticks
	openTimer: number | null = null;

	// notes
	notes = new Map<string, string>(); // "date|taskId" -> note text
	noteOpen: { taskId: string; mode: 'view' | 'edit' } | null = null;
	noteDraftText: string | null = null; // typed text that survives a redraw
	focusNote = false;
	flushNote: (() => Promise<void>) | null = null; // saves the open editor
	preview: HTMLElement | null = null; // the floating live preview
	previewComp: Component | null = null; // lifetime of the Markdown currently in it
	previewTimer: number | null = null;
	previewSeq = 0; // makes sure an older render can't overwrite a newer one
	popScope: (() => void) | null = null; // releases the Ctrl+Enter key scope of the open note editor
	selGrid: HTMLElement | null = null; // the day grid on screen
	selCell: HTMLElement | null = null; // the selected day's cell, if it's in this month
	lastSel: { date: string; x: number; y: number } | null = null; // where the selection square was
	body: HTMLElement; // everything that gets redrawn; the edge handles live outside it
	customW: number | null = null;
	customH: number | null = null;
	topOverride: number | null = null; // set by dragging the top edge, for this session only
	tips = new Tooltips();
	component = new Component(); // lifetime for rendered Markdown

	constructor(
		plugin: TaskTrackerPlugin,
		anchor: HTMLElement | null,
		onClosed: () => void,
	) {
		this.plugin = plugin;
		this.anchor = anchor;
		this.onClosed = onClosed;
		const pm = plugin.settings.popupMonth;
		this.month = pm
			? moment(`${pm}-01`).startOf('month')
			: moment().startOf('month');
		this.selected = moment().format('YYYY-MM-DD');
		this.el = document.body.createDiv({
			cls: ['tt-popup', `tt-size-${plugin.settings.popupSize}`],
		});
		this.body = this.el.createDiv({ cls: 'tt-body' });

		// Edge handles (desktop only): right = width, top = height
		if (!Platform.isMobile) {
			const right = this.el.createDiv({ cls: 'tt-rz tt-rz-r' });
			const top = this.el.createDiv({ cls: 'tt-rz tt-rz-t' });
			right.addEventListener('pointerdown', (e: PointerEvent) =>
				this.startDrag('r', e),
			);
			top.addEventListener('pointerdown', (e: PointerEvent) =>
				this.startDrag('t', e),
			);
		}
	}

	async open() {
		this.plugin.store.clearCache();
		this.component.load();

		if (!Platform.isMobile) {
			const saved = loadSize(this.plugin.app.vault.getName());
			this.customW = saved?.w ?? null;
			this.customH = saved?.h ?? null;
		}

		document.addEventListener('pointerdown', this.onOutside, true);
		document.addEventListener('keydown', this.onKey, true);
		try {
			await this.render();
		} catch (e) {
			console.error('Task Tracker: failed to draw the calendar', e);
			new Notice(
				`Task Tracker failed to draw: ${e instanceof Error ? e.message : String(e)}`,
			);
			void this.close(false);
		}
	}

	// save = true keeps the drafts (and any note being edited), false throws them away
	async close(save = false) {
		if (this.closed) return;
		this.closed = true;

		// read the note editor now, before the popup is removed
		const noteSave = save && this.flushNote ? this.flushNote() : null;
		this.flushNote = null;

		if (this.openTimer !== null) window.clearTimeout(this.openTimer);
		document.removeEventListener('pointerdown', this.onOutside, true);
		document.removeEventListener('keydown', this.onKey, true);
		this.tips.hide();
		this.hidePreview();
		this.releaseScope();
		this.component.unload();
		this.el.remove();

		if (noteSave) await noteSave;
		if (save && this.pending.size > 0) {
			await this.plugin.saveCounts([...this.pending.values()]);
		}
		this.onClosed();
	}

	// Clicking outside the popup saves and closes
	onOutside = (e: Event) => {
		const target = e.target as HTMLElement;
		if (this.el.contains(target)) return;
		if (this.anchor && this.anchor.contains(target)) return;
		if (target.closest?.('.modal-container')) return; // clicks inside the confirm dialog
		if (target.closest?.('[data-tt-open-cal]')) return; // "open on calendar" buttons move the popup, not close it

		// If you were typing a count, commit it before saving
		const active = document.activeElement as HTMLElement | null;
		if (active && this.el.contains(active)) active.blur();

		void this.close(true);
	};

	onKey = (e: KeyboardEvent) => {
		if (
			(e.ctrlKey || e.metaKey) &&
			!e.shiftKey &&
			e.key.toLowerCase() === 'z'
		) {
			const tag = (e.target as HTMLElement | null)?.tagName;
			const typing = tag === 'INPUT' || tag === 'TEXTAREA';
			if (typing || document.querySelector('.modal-container')) return;
			if (this.undoStack.length === 0) return;
			e.preventDefault();
			e.stopPropagation();
			this.undo();
			return;
		}

		if (e.key !== 'Escape') return;
		if (document.querySelector('.modal-container')) return; // let the dialog handle it
		const target = e.target as HTMLElement | null;
		if (target?.classList?.contains('tt-count-input')) return; // the input handles it
		if (target?.classList?.contains('tt-note-input')) return; // the note editor handles it

		if (this.mode !== 'days') {
			this.mode = 'days';
			void this.render();
			return;
		}
		if (this.filterState.open) {
			this.filterState.open = false;
			void this.render();
			return;
		}
		if (this.editingTaskId) {
			this.editingTaskId = null;
			void this.render();
			return;
		}
		if (this.noteOpen) {
			this.noteOpen = null;
			this.flushNote = null;
			this.noteDraftText = null;
			void this.render();
			return;
		}
		void this.close(false); // plain calendar: discard drafts and close
	};

	// ---------- counts (saved values + drafts) ----------

	async ensureMonth(month: string) {
		if (this.cache.has(month)) return;
		const [entries, notes] = await Promise.all([
			this.plugin.store.load(month),
			this.plugin.store.loadNotes(month),
		]);

		const map = new Map<string, number>();
		for (const e of entries) {
			const key = `${e.date}|${e.taskId}`;
			map.set(key, (map.get(key) ?? 0) + e.count);
		}
		this.cache.set(month, map);

		for (const n of notes) this.notes.set(`${n.date}|${n.taskId}`, n.text);
	}

	getCount(date: string, taskId: string): number {
		const key = `${date}|${taskId}`;
		const draft = this.pending.get(key);
		if (draft) return draft.count;
		return this.cache.get(date.slice(0, 7))?.get(key) ?? 0;
	}

	setCount(date: string, taskId: string, value: number) {
		const n = clampCount(value);
		const key = `${date}|${taskId}`;
		const saved = this.cache.get(date.slice(0, 7))?.get(key) ?? 0;
		if (n === saved)
			this.pending.delete(key); // back to the saved value: not a change
		else this.pending.set(key, { taskId, date, count: n });
	}

	adjust(taskId: string, delta: number, fromScroll = false) {
		const date = this.selected;
		const before = this.getCount(date, taskId);
		const after = clampCount(before + delta);
		if (after === before) return; // already at 0 or the cap

		if (fromScroll) {
			const open = this.openStep;
			if (open && open.taskId === taskId && open.date === date) {
				open.after = after; // same burst: extend the step
			} else {
				this.closeOpenStep();
				this.openStep = { taskId, date, before, after };
				this.pushStep(this.openStep);
			}
			// every tick restarts the pause timer
			if (this.openTimer !== null) window.clearTimeout(this.openTimer);
			this.openTimer = window.setTimeout(() => {
				this.openTimer = null;
				if (this.closeOpenStep()) void this.render(); // a net-zero step was dropped
			}, SCROLL_PAUSE_MS);
		} else {
			this.closeOpenStep();
			this.pushStep({ taskId, date, before, after });
		}

		this.setCount(date, taskId, after);
		void this.render();
	}

	// A typed number is always its own step
	setTyped(taskId: string, value: number) {
		this.closeOpenStep();
		const date = this.selected;
		const before = this.getCount(date, taskId);
		const after = clampCount(value);
		if (after === before) return;
		this.pushStep({ taskId, date, before, after });
		this.setCount(date, taskId, after);
	}

	pushStep(step: UndoStep) {
		this.undoStack.push(step);
		if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
	}

	// Ends the open scroll step. Returns true if it was dropped for netting out to zero.
	closeOpenStep(): boolean {
		if (this.openTimer !== null) {
			window.clearTimeout(this.openTimer);
			this.openTimer = null;
		}
		const step = this.openStep;
		this.openStep = null;
		if (step && step.before === step.after) {
			const i = this.undoStack.indexOf(step);
			if (i >= 0) this.undoStack.splice(i, 1);
			return true;
		}
		return false;
	}

	undo() {
		this.closeOpenStep();
		const step = this.undoStack.pop();
		if (!step) return;
		this.setCount(step.date, step.taskId, step.before);
		// show the day that was changed
		this.selected = step.date;
		this.month = moment(step.date).startOf('month');
		this.mode = 'days';
		void this.render();
	}

	clearUndo() {
		this.closeOpenStep();
		this.undoStack = [];
	}

	// Turn the count number into a text box
	startTyping(countEl: HTMLElement, taskId: string) {
		const input = createEl('input', {
			type: 'number',
			cls: 'tt-count-input',
		});
		input.value = String(this.getCount(this.selected, taskId));
		countEl.replaceWith(input);

		let done = false;
		const commit = () => {
			if (done) return;
			done = true;
			const n = parseInt(input.value, 10);
			if (!Number.isNaN(n)) this.setTyped(taskId, n);
			void this.render();
		};

		input.onkeydown = (e) => {
			if (e.key === 'Enter') commit();
			else if (e.key === 'Escape') {
				e.stopPropagation();
				done = true; // cancel this edit only
				void this.render();
			}
		};
		input.onblur = commit;
		input.focus();
		input.select();
	}

	// ---------- notes ----------

	getNote(date: string, taskId: string): string {
		return this.notes.get(`${date}|${taskId}`) ?? '';
	}

	// Saves (or deletes, if empty) a note. Skips the write if nothing changed.
	async saveNoteText(taskId: string, date: string, raw: string) {
		this.noteDraftText = null;
		const text = raw.trim() === '' ? '' : raw.replace(/\s+$/, '');
		const key = `${date}|${taskId}`;
		if (text === (this.notes.get(key) ?? '')) return;
		if (text === '') this.notes.delete(key);
		else this.notes.set(key, text);
		await this.plugin.store.saveNote(taskId, date, text);
	}

	// Closes any open note. An editor that's still open is saved, not discarded.
	leaveNote() {
		const flush = this.flushNote;
		this.flushNote = null;
		this.noteOpen = null;
		this.noteDraftText = null;
		this.hidePreview();
		if (flush) void flush();
	}

	hidePreview() {
		this.previewSeq++; // cancels any render still in progress
		if (this.previewTimer !== null) {
			window.clearTimeout(this.previewTimer);
			this.previewTimer = null;
		}
		this.preview?.remove();
		this.preview = null;
		if (this.previewComp) {
			this.component.removeChild(this.previewComp);
			this.previewComp = null;
		}
	}

	releaseScope() {
		this.popScope?.();
		this.popScope = null;
	}

	// Wires a note text box to the floating preview
	attachLivePreview(ta: HTMLTextAreaElement) {
		ta.addEventListener('input', () => {
			if (this.previewTimer !== null)
				window.clearTimeout(this.previewTimer);
			this.previewTimer = window.setTimeout(() => {
				this.previewTimer = null;
				void this.updatePreview(ta);
			}, 150);
		});
		void this.updatePreview(ta); // shows straight away if the note already has text
	}

	async updatePreview(ta: HTMLTextAreaElement) {
		const text = ta.value;
		if (text.trim() === '') {
			this.hidePreview();
			return;
		}

		const seq = ++this.previewSeq;
		const comp = this.component.addChild(new Component());
		const body = createDiv({ cls: 'tt-note-live-body' });
		await MarkdownRenderer.render(this.plugin.app, text, body, '', comp);

		// something newer happened while rendering: throw this result away
		if (seq !== this.previewSeq || this.closed || !ta.isConnected) {
			this.component.removeChild(comp);
			return;
		}

		if (this.previewComp) this.component.removeChild(this.previewComp);
		this.previewComp = comp;

		if (!this.preview) {
			this.preview = document.body.createDiv({ cls: 'tt-note-live' });
			this.preview.createDiv({
				cls: 'tt-note-live-label',
				text: 'Preview',
			});
		}
		const tip = this.preview;
		tip.querySelector('.tt-note-live-body')?.remove();
		tip.appendChild(body);
		tip.style.fontSize = getComputedStyle(this.el).fontSize; // follows Compact / Comfortable

		this.positionPreview(ta);
		tip.scrollTop = tip.scrollHeight; // follow the end of a long note
	}

	positionPreview(ta: HTMLElement) {
		const tip = this.preview;
		if (!tip) return;

		const pop = this.el.getBoundingClientRect();
		const box = ta.getBoundingClientRect();
		const m = 8;
		const vw = window.innerWidth;
		const vh = window.innerHeight;

		// beside the popup on desktop, if there's room on either side
		let left: number | null = null;
		if (!Platform.isMobile) {
			const w = 320;
			if (pop.right + m + w <= vw - m) left = pop.right + m;
			else if (pop.left - m - w >= m) left = pop.left - m - w;
		}

		if (left !== null) {
			tip.style.width = '320px';
			tip.style.maxHeight = `${Math.min(vh - m * 2, vh * 0.7)}px`;
			tip.style.left = `${left}px`;
			tip.style.bottom = 'auto';
			const top = Math.max(
				m,
				Math.min(box.top, vh - tip.offsetHeight - m),
			);
			tip.style.top = `${top}px`;
		} else {
			// phone (or no room beside the popup): above the text box
			tip.style.width = `${pop.width}px`;
			tip.style.left = `${Math.max(m, pop.left)}px`;
			tip.style.top = 'auto';
			tip.style.bottom = `${vh - box.top + m}px`;
			tip.style.maxHeight = `${Math.max(80, box.top - m * 2)}px`;
		}
	}

	toggleNote(taskId: string) {
		const open = this.noteOpen;
		if (open && open.taskId === taskId) {
			this.leaveNote();
			void this.render();
			return;
		}
		this.leaveNote();
		const has = this.getNote(this.selected, taskId) !== '';
		this.noteOpen = { taskId, mode: has ? 'view' : 'edit' };
		this.focusNote = !has;
		void this.render();
	}

	// Task name + first line of each note, for the hover / long-press preview
	noteLines(date: string, tasks: Task[]): TipLine[] {
		const lines: TipLine[] = [];
		for (const t of tasks) {
			const text = this.getNote(date, t.id);
			if (!text) continue;
			lines.push({ text: t.name, head: true });
			lines.push({ text: plainPreview(text, 80) });
		}
		return lines;
	}

	drawNote(panel: HTMLElement, task: Task) {
		const text = this.getNote(this.selected, task.id);
		const open =
			this.noteOpen && this.noteOpen.taskId === task.id
				? this.noteOpen
				: null;

		// Collapsed: a "Notes..." line, if there is a note
		if (!open) {
			if (!text) return;
			const preview = panel.createDiv({
				cls: 'tt-note-preview',
				text: 'Notes...',
			});
			preview.onclick = () => {
				this.leaveNote();
				this.noteOpen = { taskId: task.id, mode: 'view' };
				void this.render();
			};
			return;
		}

		const box = panel.createDiv({ cls: 'tt-note-box' });
		const date = this.selected;

		// Reading: rendered Markdown. Click the text to edit.
		if (open.mode === 'view' && text) {
			const md = box.createDiv({ cls: 'tt-note-md' });
			void MarkdownRenderer.render(
				this.plugin.app,
				text,
				md,
				'',
				this.component,
			);

			md.addEventListener('click', (e) => {
				const el = e.target as HTMLElement;

				// links do their own thing and never start an edit
				const link = el.closest('a');
				if (link) {
					const href = link.getAttribute('data-href');
					if (link.classList.contains('internal-link') && href) {
						e.preventDefault();
						void this.plugin.app.workspace.openLinkText(
							href,
							'',
							false,
						);
					}
					return;
				}
				if (el.closest('input, button')) return; // checkboxes, buttons
				if ((window.getSelection()?.toString() ?? '').length > 0)
					return; // selecting text

				this.noteOpen = { taskId: task.id, mode: 'edit' };
				this.focusNote = true;
				void this.render();
			});

			const actions = box.createDiv({ cls: 'tt-note-actions' });
			const close = actions.createEl('button', {
				cls: 'tt-nb tt-nb-close',
			});
			drawReturnIcon(close);
			close.ariaLabel = 'Close note';
			close.onclick = () => {
				this.noteOpen = null;
				void this.render();
			};
			return;
		}

		// Editing: plain text box
		const ta = box.createEl('textarea', {
			cls: 'tt-note-input',
			attr: { rows: '4', placeholder: 'Write a note… (Markdown works)' },
		});
		ta.value = this.noteDraftText ?? text;
		ta.addEventListener('input', () => {
			this.noteDraftText = ta.value;
		});
		this.attachLivePreview(ta);

		let saving = false;
		const save = async () => {
			if (saving) return; // the shortcut and the key handler can both fire
			saving = true;
			const v = ta.value;
			this.flushNote = null;
			this.noteOpen = null;
			await this.saveNoteText(task.id, date, v);
			void this.render();
		};
		const cancel = () => {
			this.flushNote = null;
			this.noteDraftText = null;
			this.noteOpen = null;
			void this.render();
		};

		ta.onkeydown = (e) => {
			if (e.key === 'Escape') {
				e.preventDefault();
				cancel();
			} else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
				e.preventDefault();
				void save();
			}
		};

		// Ctrl/Cmd+Enter saves and closes, even when Obsidian has its own hotkey for it
		this.popScope = bindSaveShortcut(
			this.plugin.app,
			ta,
			() => void save(),
		);

		// leaving the note any other way (another day, a picker, clicking outside) saves it
		this.flushNote = () => this.saveNoteText(task.id, date, ta.value);

		const actions = box.createDiv({ cls: 'tt-note-actions' });
		actions.createSpan({
			cls: 'tt-note-hint',
			text: 'Ctrl/Cmd+Enter to save',
		});

		const cancelBtn = actions.createEl('button', {
			cls: 'tt-nb tt-nb-cancel',
		});
		setIcon(cancelBtn, 'x');
		cancelBtn.ariaLabel = 'Discard';
		cancelBtn.onclick = cancel;

		const saveBtn = actions.createEl('button', { cls: 'tt-nb tt-nb-save' });
		setIcon(saveBtn, 'check');
		saveBtn.ariaLabel = 'Save note';
		saveBtn.onclick = () => void save();

		if (this.focusNote) {
			this.focusNote = false;
			ta.focus();
			ta.setSelectionRange(ta.value.length, ta.value.length);
			ta.scrollIntoView({ block: 'nearest' });
		}
	}

	// ---------- positioning ----------

	position() {
		const w = this.el.offsetWidth;
		const h = this.el.offsetHeight;
		let left: number;
		let top: number;

		if (Platform.isMobile || !this.anchor) {
			left = (window.innerWidth - w) / 2;
			top = (window.innerHeight - h) / 2;
		} else {
			const r = this.anchor.getBoundingClientRect();
			left = r.right + 8;
			top = this.topOverride ?? r.top;
		}

		left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
		top = Math.max(8, Math.min(top, window.innerHeight - h - 8));
		this.el.style.left = `${left}px`;
		this.el.style.top = `${top}px`;
	}

	// ---------- resizing (desktop) ----------

	presetWidth(): number {
		return this.plugin.settings.popupSize === 'comfortable' ? 375 : 300;
	}

	// Smallest height that still shows the whole calendar, the footer and a little of the task list
	minHeight(): number {
		const cs = getComputedStyle(this.el);
		const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
		const top =
			this.body.querySelector<HTMLElement>('.tt-top')?.offsetHeight ?? 0;
		const bottom =
			this.body.querySelector<HTMLElement>('.tt-bottom')?.offsetHeight ??
			0;
		return Math.ceil(pad + top + bottom + 96);
	}

	applySize() {
		if (Platform.isMobile) return;
		const vw = window.innerWidth;
		const vh = window.innerHeight;

		this.el.style.width =
			this.customW === null
				? ''
				: `${Math.max(this.presetWidth(), Math.min(this.customW, vw - 16))}px`;

		if (this.customH === null) {
			this.el.style.height = '';
			this.el.style.minHeight = '';
		} else {
			const min = this.minHeight();
			this.el.style.minHeight = `${min}px`;
			this.el.style.height = `${Math.max(min, Math.min(this.customH, vh - 16))}px`;
		}
	}

	startDrag(edge: 'r' | 't' | 'b', e: PointerEvent) {
		if (e.button !== 0) return;
		e.preventDefault();
		const target = e.currentTarget as HTMLElement;
		target.setPointerCapture(e.pointerId);

		const rect = this.el.getBoundingClientRect();
		const startX = e.clientX;
		const startY = e.clientY;
		const vw = window.innerWidth;
		const vh = window.innerHeight;
		const minW = this.presetWidth();
		const minH = this.minHeight();

		const move = (ev: PointerEvent) => {
			if (edge === 'r') {
				const w = Math.max(
					minW,
					Math.min(
						rect.width + (ev.clientX - startX),
						vw - 8 - rect.left,
					),
				);
				this.customW = Math.round(w);
				this.el.style.width = `${this.customW}px`;
				return;
			}

			const dy = ev.clientY - startY;
			const raw = edge === 'b' ? rect.height + dy : rect.height - dy;
			const maxH = edge === 'b' ? vh - 8 - rect.top : rect.bottom - 8;
			const h = Math.round(Math.max(minH, Math.min(raw, maxH)));
			this.customH = h;
			this.el.style.minHeight = `${minH}px`;
			this.el.style.height = `${h}px`;

			if (edge === 't') {
				// the bottom edge stays put, so the popup grows upward
				const top = rect.bottom - h;
				this.topOverride = top;
				this.el.style.top = `${top}px`;
			}
		};

		const up = () => {
			target.removeEventListener('pointermove', move);
			target.removeEventListener('pointerup', up);
			target.removeEventListener('pointercancel', up);
			saveSize(this.plugin.app.vault.getName(), {
				w: this.customW,
				h: this.customH,
			});
			void this.render(); // brings up the reset button
		};

		target.addEventListener('pointermove', move);
		target.addEventListener('pointerup', up);
		target.addEventListener('pointercancel', up);
	}

	resetSize() {
		this.customW = null;
		this.customH = null;
		this.topOverride = null;
		saveSize(this.plugin.app.vault.getName(), null);
		void this.render();
	}

	// Bottom strip: the grip you drag for height, and the reset button once the size has changed
	drawEdge(parent: HTMLElement) {
		if (Platform.isMobile) return;
		const edge = parent.createDiv({ cls: 'tt-edge' });
		edge.createDiv({ cls: 'tt-grip' });
		edge.addEventListener('pointerdown', (e: PointerEvent) => {
			if ((e.target as HTMLElement).closest('.tt-reset-btn')) return;
			this.startDrag('b', e);
		});

		if (this.customW !== null || this.customH !== null) {
			const reset = edge.createEl('button', {
				cls: 'tt-head-btn tt-reset-btn',
			});
			setIcon(reset, 'minimize-2');
			reset.ariaLabel = 'Reset size';
			reset.onclick = () => this.resetSize();
		}
	}

	// ---------- drawing ----------

	async render() {
		if (this.closed) return;
		this.tips.hide();
		this.hidePreview();
		this.releaseScope();
		const root = this.body;

		// Month / year pickers replace the whole popup content
		if (this.mode !== 'days') {
			root.empty();
			const wrap = root
				.createDiv({ cls: 'tt-top' })
				.createDiv({ cls: 'tt-center' });
			if (this.mode === 'months') this.drawMonthPicker(wrap);
			else this.drawYearPicker(wrap);
			root.createDiv({ cls: 'tt-spacer' });
			this.drawEdge(root.createDiv({ cls: 'tt-bottom' }));
			this.applySize();
			this.position();
			return;
		}

		await this.ensureMonth(this.month.format('YYYY-MM'));
		await this.ensureMonth(this.selected.slice(0, 7));
		if (this.closed || this.mode !== 'days') return; // things changed while loading
		this.rememberMonth();

		root.empty();

		// 1. the calendar: never scrolls, always centred at its normal size
		const top = root.createDiv({ cls: 'tt-top' });
		const center = top.createDiv({ cls: 'tt-center' });
		this.drawHeader(center);
		this.drawFilter(center);
		this.drawGrid(center);

		// 2. extra height goes here, between the calendar and the tasks
		root.createDiv({ cls: 'tt-spacer' });

		// 3. the task list: the only part that scrolls
		this.drawDayPanel(root);

		// 4. pinned footer
		const bottom = root.createDiv({ cls: 'tt-bottom' });
		this.drawAddTask(bottom);
		this.drawUnsaved(bottom);
		this.drawEdge(bottom);

		this.applySize();
		this.position();
		this.placeSelBox();
	}

	drawHeader(root: HTMLElement) {
		const header = root.createDiv({ cls: 'tt-header' });

		// Row 1: notes on the left, year in the middle, stats and graph on the right
		const top = header.createDiv({ cls: 'tt-year-row' });
		const left = top.createDiv({ cls: 'tt-head-left' });
		const year = top.createDiv({
			cls: 'tt-year tt-clickable',
			text: this.month.format('YYYY'),
		});
		const right = top.createDiv({ cls: 'tt-head-right' });
		year.onclick = () => this.openYears();

		const notesBtn = left.createEl('button', { cls: 'tt-nav tt-head-btn' });
		setIcon(notesBtn, notesIconId());
		notesBtn.ariaLabel = 'All notes';
		notesBtn.onclick = () => {
			void this.plugin.openNotes(); // saves your drafts, closes this popup, opens the page
		};
		notesBtn.ariaLabel = 'All notes';
		notesBtn.onclick = () => {
			void this.plugin.openNotes(); // saves your drafts, closes this popup, opens the page
		};

		const statsBtn = right.createEl('button', {
			cls: 'tt-nav tt-head-btn',
		});
		setIcon(statsBtn, 'bar-chart-3');
		statsBtn.ariaLabel = 'Open stats';
		statsBtn.onclick = () => {
			void this.plugin.openStats(); // saves your drafts, closes this popup, opens the page
		};

		const graphBtn = right.createEl('button', {
			cls: 'tt-nav tt-head-btn',
		});
		setIcon(graphBtn, 'trending-up');
		graphBtn.ariaLabel = 'Graph';
		graphBtn.onclick = () => {
			void this.plugin.openGraph(); // saves your drafts, closes this popup, opens the page
		};

		// Row 2: month with arrows
		const row = header.createDiv({ cls: 'tt-month-row' });
		const prev = row.createEl('button', { cls: 'tt-nav' });
		setIcon(prev, 'chevron-left');
		prev.ariaLabel = 'Previous month';
		const month = row.createDiv({
			cls: 'tt-month tt-clickable',
			text: this.month.format('MMMM'),
		});
		const next = row.createEl('button', { cls: 'tt-nav' });
		setIcon(next, 'chevron-right');
		next.ariaLabel = 'Next month';

		month.onclick = () => this.openMonths();
		prev.onclick = () => {
			this.month.subtract(1, 'month');
			void this.render();
		};
		next.onclick = () => {
			this.month.add(1, 'month');
			void this.render();
		};
	}

	openMonths() {
		this.leaveNote();
		this.pickerYear = this.month.year();
		this.editingTaskId = null;
		this.mode = 'months';
		void this.render();
	}

	// Moves an open popup to a day, in place: no closing, no rebuild, no flash
	goTo(date: string) {
		if (this.closed) return;
		this.leaveNote(); // saves a note you were typing
		this.editingTaskId = null;
		this.filterState.open = false;
		this.mode = 'days';
		this.selected = date;
		this.month = moment(date).startOf('month');
		void this.render();
	}

	// Remembers the month on screen. The current month is stored as "follow today", so the
	// popup never reopens on a stale month just because you left it on this one.
	rememberMonth() {
		const keep = this.month.isSame(moment(), 'month')
			? ''
			: this.month.format('YYYY-MM');
		const cfg = this.plugin.settings;
		if (cfg.popupMonth === keep) return;
		cfg.popupMonth = keep;
		void this.plugin.saveSettings();
	}

	// The selection square is one element that slides from the old day to the new one
	placeSelBox() {
		const grid = this.selGrid;
		const cell = this.selCell;
		if (!grid || !cell || !cell.isConnected) {
			this.lastSel = null; // the selected day isn't in this month, so there's no square
			return;
		}

		const x = cell.offsetLeft;
		const y = cell.offsetTop;
		const box = createDiv({ cls: 'tt-selbox' });
		box.style.width = `${cell.offsetWidth}px`;
		box.style.height = `${cell.offsetHeight}px`;
		grid.insertBefore(box, grid.firstChild); // first, so it sits behind the dates and markers

		const at = (px: number, py: number) => {
			box.style.transform = `translate(${px}px, ${py}px)`;
		};

		const prev = this.lastSel;
		if (prev && prev.date !== this.selected && !reducedMotion()) {
			at(prev.x, prev.y); // start on the old day
			void box.offsetWidth; // let the browser draw that first
			box.addClass('tt-selbox-anim');
			at(x, y); // and slide to the new one
		} else {
			at(x, y); // same day (a count changed, say): no movement
		}
		this.lastSel = { date: this.selected, x, y };
	}

	openYears() {
		this.leaveNote();
		this.decadeStart = Math.floor(this.month.year() / 10) * 10;
		this.editingTaskId = null;
		this.mode = 'years';
		void this.render();
	}

	drawMonthPicker(root: HTMLElement) {
		const header = root.createDiv({ cls: 'tt-picker-header' });
		const prev = header.createEl('button', { text: '‹', cls: 'tt-nav' });
		const title = header.createDiv({
			cls: 'tt-month tt-clickable',
			text: String(this.pickerYear),
		});
		const next = header.createEl('button', { text: '›', cls: 'tt-nav' });

		prev.onclick = () => {
			this.pickerYear -= 1;
			void this.render();
		};
		next.onclick = () => {
			this.pickerYear += 1;
			void this.render();
		};
		title.onclick = () => {
			this.decadeStart = Math.floor(this.pickerYear / 10) * 10;
			this.mode = 'years';
			void this.render();
		};

		const grid = root.createDiv({ cls: 'tt-picker-grid' });
		const now = moment();

		for (let m = 0; m < 12; m++) {
			const cell = grid.createDiv({
				cls: 'tt-picker-cell',
				text: moment([2000, m, 1]).format('MMM'),
			});
			if (
				this.month.year() === this.pickerYear &&
				this.month.month() === m
			) {
				cell.addClass('tt-picker-selected');
			}
			if (now.year() === this.pickerYear && now.month() === m) {
				cell.addClass('tt-picker-today');
			}
			cell.onclick = () => {
				this.month = moment([this.pickerYear, m, 1]);
				this.mode = 'days';
				void this.render();
			};
		}
	}

	drawYearPicker(root: HTMLElement) {
		const header = root.createDiv({ cls: 'tt-picker-header' });
		const prev = header.createEl('button', { text: '‹', cls: 'tt-nav' });
		header.createDiv({
			cls: 'tt-month',
			text: `${this.decadeStart} – ${this.decadeStart + 9}`,
		});
		const next = header.createEl('button', { text: '›', cls: 'tt-nav' });

		prev.onclick = () => {
			this.decadeStart -= 10;
			void this.render();
		};
		next.onclick = () => {
			this.decadeStart += 10;
			void this.render();
		};

		const grid = root.createDiv({ cls: 'tt-picker-grid' });
		const thisYear = moment().year();

		// 12 cells: one year before the decade, the decade, one year after
		for (let y = this.decadeStart - 1; y <= this.decadeStart + 10; y++) {
			const cell = grid.createDiv({
				cls: 'tt-picker-cell',
				text: String(y),
			});
			if (y < this.decadeStart || y > this.decadeStart + 9)
				cell.addClass('tt-picker-dim');
			if (y === this.month.year()) cell.addClass('tt-picker-selected');
			if (y === thisYear) cell.addClass('tt-picker-today');
			cell.onclick = () => {
				this.pickerYear = y;
				this.mode = 'months';
				void this.render();
			};
		}
	}

	drawFilter(root: HTMLElement) {
		drawTaskFilter(this.plugin, root, this.filterState, () => {
			void this.render();
		});
	}

	drawGrid(root: HTMLElement) {
		const grid = root.createDiv({ cls: 'tt-grid' });
		this.selGrid = grid;
		this.selCell = null;
		const start = this.plugin.settings.weekStartsOn;
		const visible = this.plugin.visibleTasks();

		// Exactly one task selected -> bubble heatmap instead of markers
		const heatTask = visible.length === 1 ? visible[0] : undefined;
		let max = 0;
		if (heatTask) {
			for (let d = 1; d <= this.month.daysInMonth(); d++) {
				const date = this.month.clone().date(d).format('YYYY-MM-DD');
				max = Math.max(max, this.getCount(date, heatTask.id)); // includes drafts
			}
		}

		for (let i = 0; i < 7; i++) {
			grid.createDiv({
				cls: 'tt-weekday',
				text: moment()
					.day((start + i) % 7)
					.format('dd'),
			});
		}

		const offset = (this.month.day() - start + 7) % 7;
		for (let i = 0; i < offset; i++) {
			grid.createDiv({ cls: 'tt-day tt-empty' });
		}

		const today = moment().format('YYYY-MM-DD');
		for (let d = 1; d <= this.month.daysInMonth(); d++) {
			const date = this.month.clone().date(d).format('YYYY-MM-DD');
			const cell = grid.createDiv({ cls: 'tt-day' });
			if (date === today) cell.addClass('tt-today');
			if (date === this.selected) this.selCell = cell;

			if (heatTask) {
				const n = this.getCount(date, heatTask.id);
				if (n > 0 && max > 0) {
					// Area is proportional to the count, so diameter scales with the square root
					const size = Math.max(35, 130 * Math.sqrt(n / max)); // % of the cell width
					const bubble = cell.createDiv({ cls: 'tt-bubble' });
					bubble.style.width = `${size}%`;
					bubble.style.backgroundColor = heatTask.color;
				}
				cell.createDiv({ cls: 'tt-daynum', text: String(d) });

				// A short bar under the date means there is a note
				const slot = cell.createDiv({ cls: 'tt-note-slot' });
				if (this.getNote(date, heatTask.id) !== '') {
					const bar = slot.createDiv({ cls: 'tt-note-bar' });
					bar.style.backgroundColor = heatTask.color;
				}
			} else {
				cell.createDiv({ cls: 'tt-daynum', text: String(d) });

				const items: {
					color: string;
					hasCount: boolean;
					hasNote: boolean;
				}[] = [];
				for (const task of visible) {
					const hasCount = this.getCount(date, task.id) > 0; // drafts included
					const hasNote = this.getNote(date, task.id) !== '';
					if (hasCount || hasNote)
						items.push({ color: task.color, hasCount, hasNote });
				}

				const marks = cell.createDiv({ cls: 'tt-marks' });
				const shown = items.length > 3 ? 2 : items.length;
				for (const it of items.slice(0, shown)) {
					drawMarker(marks, it.color, it.hasCount, it.hasNote);
				}
				if (items.length > 3) {
					marks.createSpan({
						cls: 'tt-marks-more',
						text: `+${items.length - 2}`,
					});
				}
			}

			// Hover (desktop) or press-and-hold (touch) previews the notes on this day
			const lines = this.noteLines(date, heatTask ? [heatTask] : visible);
			if (lines.length > 0) this.tips.attach(cell, lines);

			cell.onclick = () => {
				this.leaveNote();
				this.selected = date;
				void this.render();
			};
		}

		if (heatTask && max > 0) {
			root.createDiv({
				cls: 'tt-legend',
				text: `Bubble size = times done · largest this month: ${max}`,
			});
		}
	}

	drawDayPanel(root: HTMLElement) {
		const panel = root.createDiv({ cls: 'tt-panel' });
		panel.createDiv({
			cls: 'tt-panel-title',
			text: moment(this.selected).format('dddd, D MMMM'),
		});

		if (this.plugin.settings.tasks.length === 0) {
			panel.createDiv({
				cls: 'tt-hint',
				text: 'No tasks yet. Add your first one below.',
			});
			return;
		}

		// Only the tasks ticked in the filter get a row
		for (const task of this.plugin.visibleTasks()) {
			const row = panel.createDiv({ cls: 'tt-row' });
			const dot = row.createSpan({ cls: 'tt-dot' });
			dot.style.backgroundColor = task.color;

			// --- Edit mode: name, color swatches, delete, save ---
			if (this.editingTaskId === task.id) {
				let pendingColor = task.color;

				const input = row.createEl('input', {
					type: 'text',
					cls: 'tt-input',
				});
				input.value = task.name;
				const save = row.createEl('button', { cls: 'tt-step' });
				setIcon(save, 'check');

				const swatches = panel.createDiv({ cls: 'tt-swatches' });
				const swatchEls: HTMLElement[] = [];

				const highlight = () => {
					swatchEls.forEach((el, i) =>
						el.toggleClass(
							'tt-swatch-on',
							COLORS[i] === pendingColor,
						),
					);
				};

				COLORS.forEach((c) => {
					const s = swatches.createSpan({ cls: 'tt-swatch' });
					s.style.backgroundColor = c;
					s.onclick = () => {
						pendingColor = c;
						dot.style.backgroundColor = c;
						custom.value = c;
						highlight();
					};
					swatchEls.push(s);
				});

				const custom = swatches.createEl('input', {
					type: 'color',
					cls: 'tt-custom',
				});
				custom.value = pendingColor;
				custom.oninput = () => {
					pendingColor = custom.value;
					dot.style.backgroundColor = pendingColor;
					highlight();
				};

				const del = swatches.createEl('button', {
					cls: 'tt-icon-btn tt-delete',
				});
				setIcon(del, 'trash-2');
				del.ariaLabel = 'Delete task';
				del.onclick = () => {
					new ConfirmDeleteModal(
						this.plugin.app,
						task.name,
						async () => {
							await this.plugin.deleteTask(task.id);
							this.editingTaskId = null;
							void this.render();
						},
					).open();
				};
				highlight();

				const commit = async () => {
					const name = input.value.trim() || task.name;
					await this.plugin.updateTask(task.id, {
						name,
						color: pendingColor,
					});
					this.editingTaskId = null;
					void this.render();
				};

				save.onclick = commit;
				input.onkeydown = (e) => {
					if (e.key === 'Enter') void commit();
				};
				input.focus();
				input.select();
				continue;
			}

			// --- Normal mode ---
			row.createSpan({ cls: 'tt-name', text: task.name });

			const edit = row.createEl('button', { cls: 'tt-icon-btn' });
			setIcon(edit, 'pencil');
			edit.ariaLabel = 'Edit task';
			edit.onclick = () => {
				this.leaveNote();
				this.editingTaskId = task.id;
				void this.render();
			};

			const hasNote = this.getNote(this.selected, task.id) !== '';
			const noteBtn = row.createEl('button', {
				cls: 'tt-icon-btn tt-note-btn',
			});
			if (hasNote) noteBtn.addClass('tt-note-on');
			setIcon(noteBtn, 'sticky-note');
			noteBtn.ariaLabel = hasNote ? 'View note' : 'Add note';
			noteBtn.onclick = () => this.toggleNote(task.id);

			const minus = row.createEl('button', { cls: 'tt-step' });
			setIcon(minus, 'minus');
			const countEl = row.createSpan({
				cls: 'tt-count tt-count-click',
				text: String(this.getCount(this.selected, task.id)),
			});
			countEl.title = 'Click to type, scroll to change';
			const plus = row.createEl('button', { cls: 'tt-step' });
			setIcon(plus, 'plus');

			minus.onclick = () => this.adjust(task.id, -1);
			plus.onclick = () => this.adjust(task.id, 1);
			countEl.onclick = () => this.startTyping(countEl, task.id);

			// Scroll up = +1, scroll down = -1 (limited so a trackpad doesn't race)
			countEl.addEventListener(
				'wheel',
				(e: WheelEvent) => {
					e.preventDefault();
					if (e.deltaY === 0) return;
					const now = Date.now();
					if (now - this.lastWheel < 60) return;
					this.lastWheel = now;
					this.adjust(task.id, e.deltaY < 0 ? 1 : -1, true);
				},
				{ passive: false },
			);

			// The note preview / viewer / editor sits right under the row
			this.drawNote(panel, task);
		}
	}

	drawAddTask(root: HTMLElement) {
		const row = root.createDiv({ cls: 'tt-add' });
		const input = row.createEl('input', {
			type: 'text',
			placeholder: 'New task…',
			cls: 'tt-input',
		});
		const btn = row.createEl('button', { text: 'Add', cls: 'mod-cta' });

		const submit = async () => {
			const name = input.value.trim();
			if (!name) return;
			await this.plugin.addTask(name);
			this.focusNewTask = true;
			void this.render();
		};

		btn.onclick = () => void submit();
		input.onkeydown = (e) => {
			if (e.key === 'Enter') void submit();
		};

		if (this.focusNewTask) {
			this.focusNewTask = false;
			input.focus();
		}
	}

	drawUnsaved(root: HTMLElement) {
		if (this.pending.size === 0 && this.undoStack.length === 0) return;

		const hint = root.createDiv({ cls: 'tt-unsaved' });
		hint.createSpan({
			text:
				this.pending.size > 0
					? 'Unsaved · click outside to save, Esc to discard'
					: 'No unsaved changes',
		});

		const actions = hint.createDiv({ cls: 'tt-unsaved-actions' });

		if (this.undoStack.length > 0) {
			const undo = actions.createEl('button', {
				text: `Undo (${this.undoStack.length})`,
				cls: 'tt-link',
			});
			undo.title = 'Undo the last change (Ctrl/Cmd+Z)';
			undo.onclick = () => this.undo();
		}

		if (this.pending.size > 0) {
			const discard = actions.createEl('button', {
				text: 'Discard',
				cls: 'tt-link',
			});
			discard.onclick = () => {
				this.pending.clear();
				this.clearUndo();
				void this.render();
			};
		}
	}
}

class ConfirmDeleteModal extends Modal {
	taskName: string;
	onConfirm: () => void;

	constructor(app: App, taskName: string, onConfirm: () => void) {
		super(app);
		this.taskName = taskName;
		this.onConfirm = onConfirm;
	}

	onOpen() {
		const { contentEl } = this;
		const phrase = `Delete ${this.taskName}`;

		contentEl.createEl('h3', { text: `Delete "${this.taskName}"?` });
		contentEl.createEl('p', {
			text: 'This removes the task from your calendar. Your logged history stays in the data files but will no longer be shown.',
		});

		const label = contentEl.createEl('p');
		label.appendText('Type ');
		label.createEl('strong', { text: phrase });
		label.appendText(' to confirm:');

		const input = contentEl.createEl('input', {
			type: 'text',
			cls: 'tt-confirm-input',
		});

		const buttons = contentEl.createDiv({ cls: 'tt-confirm-buttons' });
		const cancel = buttons.createEl('button', { text: 'Cancel' });
		const confirm = buttons.createEl('button', {
			text: 'Delete this task',
			cls: 'mod-warning',
		});
		confirm.disabled = true;

		input.oninput = () => {
			confirm.disabled = input.value !== phrase;
		};
		input.onkeydown = (e) => {
			if (e.key === 'Enter' && !confirm.disabled) confirm.click();
		};

		cancel.onclick = () => this.close();
		confirm.onclick = () => {
			this.close();
			this.onConfirm();
		};

		input.focus();
	}

	onClose() {
		this.contentEl.empty();
	}
}
