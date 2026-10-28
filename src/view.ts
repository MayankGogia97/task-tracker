import { App, Modal, Platform, moment, setIcon } from 'obsidian';
import type TaskTrackerPlugin from './main';
import { COLORS } from './types';

interface Change {
	taskId: string;
	date: string;
	count: number;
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
	filterOpen = false;
	mode: 'days' | 'months' | 'years' = 'days';
	pickerYear = 0;
	decadeStart = 0;

	cache = new Map<string, Map<string, number>>(); // saved counts, per month
	pending = new Map<string, Change>(); // unsaved drafts
	closed = false;
	lastWheel = 0;

	constructor(
		plugin: TaskTrackerPlugin,
		anchor: HTMLElement | null,
		onClosed: () => void,
	) {
		this.plugin = plugin;
		this.anchor = anchor;
		this.onClosed = onClosed;
		this.month = moment().startOf('month');
		this.selected = moment().format('YYYY-MM-DD');
		this.el = document.body.createDiv({ cls: 'tt-popup' });
	}

	async open() {
		document.addEventListener('pointerdown', this.onOutside, true);
		document.addEventListener('keydown', this.onKey, true);
		await this.render();
	}

	// save = true keeps the drafts, false throws them away
	async close(save = false) {
		if (this.closed) return;
		this.closed = true;
		document.removeEventListener('pointerdown', this.onOutside, true);
		document.removeEventListener('keydown', this.onKey, true);
		this.el.remove();
		if (save && this.pending.size > 0) {
			await this.plugin.store.setMany([...this.pending.values()]);
		}
		this.onClosed();
	}

	// Clicking outside the popup saves and closes
	onOutside = (e: Event) => {
		const target = e.target as HTMLElement;
		if (this.el.contains(target)) return;
		if (this.anchor && this.anchor.contains(target)) return;
		if (target.closest?.('.modal-container')) return; // clicks inside the confirm dialog

		// If you were typing a count, commit it before saving
		const active = document.activeElement as HTMLElement | null;
		if (active && this.el.contains(active)) active.blur();

		void this.close(true);
	};

	onKey = (e: KeyboardEvent) => {
		if (e.key !== 'Escape') return;
		if (document.querySelector('.modal-container')) return; // let the dialog handle it
		const target = e.target as HTMLElement | null;
		if (target?.classList?.contains('tt-count-input')) return; // the input handles it

		if (this.mode !== 'days') {
			this.mode = 'days';
			this.render();
			return;
		}

		if (this.filterOpen) {
			this.filterOpen = false;
			this.render();
			return;
		}

		if (this.editingTaskId) {
			this.editingTaskId = null;
			this.render();
			return;
		}
		void this.close(false); // plain calendar: discard drafts and close
	};

	// ---------- counts (saved values + drafts) ----------

	async ensureMonth(month: string) {
		if (this.cache.has(month)) return;
		const entries = await this.plugin.store.load(month);
		const map = new Map<string, number>();
		for (const e of entries) {
			const key = `${e.date}|${e.taskId}`;
			map.set(key, (map.get(key) ?? 0) + e.count);
		}
		this.cache.set(month, map);
	}

	getCount(date: string, taskId: string): number {
		const key = `${date}|${taskId}`;
		const draft = this.pending.get(key);
		if (draft) return draft.count;
		return this.cache.get(date.slice(0, 7))?.get(key) ?? 0;
	}

	setCount(date: string, taskId: string, value: number) {
		const n = Math.min(9999, Math.max(0, Math.floor(value)));
		const key = `${date}|${taskId}`;
		const saved = this.cache.get(date.slice(0, 7))?.get(key) ?? 0;
		if (n === saved)
			this.pending.delete(key); // back to the saved value: not a change
		else this.pending.set(key, { taskId, date, count: n });
	}

	adjust(taskId: string, delta: number) {
		this.setCount(
			this.selected,
			taskId,
			this.getCount(this.selected, taskId) + delta,
		);
		this.render();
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
			if (!Number.isNaN(n)) this.setCount(this.selected, taskId, n);
			this.render();
		};

		input.onkeydown = (e) => {
			if (e.key === 'Enter') commit();
			else if (e.key === 'Escape') {
				e.stopPropagation();
				done = true; // cancel this edit only
				this.render();
			}
		};
		input.onblur = commit;
		input.focus();
		input.select();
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
			top = r.top;
		}

		left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
		top = Math.max(8, Math.min(top, window.innerHeight - h - 8));
		this.el.style.left = `${left}px`;
		this.el.style.top = `${top}px`;
	}

	// ---------- drawing ----------

	async render() {
		if (this.closed) return;
		const root = this.el;

		// Month / year pickers replace the whole popup content
		if (this.mode !== 'days') {
			root.empty();
			if (this.mode === 'months') this.drawMonthPicker(root);
			else this.drawYearPicker(root);
			this.position();
			return;
		}

		await this.ensureMonth(this.month.format('YYYY-MM'));
		await this.ensureMonth(this.selected.slice(0, 7));
		if (this.closed || this.mode !== 'days') return; // things changed while loading

		root.empty();
		this.drawHeader(root);
		this.drawFilter(root);
		this.drawGrid(root);
		this.drawDayPanel(root);
		this.drawAddTask(root);
		this.drawUnsaved(root);
		this.position();
	}

	drawHeader(root: HTMLElement) {
		const header = root.createDiv({ cls: 'tt-header' });

		const year = header.createDiv({
			cls: 'tt-year tt-clickable',
			text: this.month.format('YYYY'),
		});
		year.onclick = () => this.openYears();

		const row = header.createDiv({ cls: 'tt-month-row' });
		const prev = row.createEl('button', { text: '‹', cls: 'tt-nav' });
		const month = row.createDiv({
			cls: 'tt-month tt-clickable',
			text: this.month.format('MMMM'),
		});
		const next = row.createEl('button', { text: '›', cls: 'tt-nav' });

		month.onclick = () => this.openMonths();
		prev.onclick = () => {
			this.month.subtract(1, 'month');
			this.render();
		};
		next.onclick = () => {
			this.month.add(1, 'month');
			this.render();
		};
	}
	drawFilter(root: HTMLElement) {
		const tasks = this.plugin.settings.tasks;
		if (tasks.length < 2) return; // nothing to filter with 0 or 1 tasks

		const visible = this.plugin.visibleTasks();
		const label =
			visible.length === tasks.length
				? 'All tasks'
				: visible.length === 1
					? (visible[0]?.name ?? '')
					: `${visible.length} of ${tasks.length} tasks`;

		const wrap = root.createDiv({ cls: 'tt-filter' });
		const btn = wrap.createEl('button', { cls: 'tt-filter-btn' });
		btn.createSpan({ text: label });
		const chev = btn.createSpan({ cls: 'tt-filter-chev' });
		setIcon(chev, this.filterOpen ? 'chevron-up' : 'chevron-down');
		btn.onclick = () => {
			this.filterOpen = !this.filterOpen;
			this.render();
		};

		if (!this.filterOpen) return;

		const list = wrap.createDiv({ cls: 'tt-filter-list' });
		if (visible.length < tasks.length) {
			const all = list.createEl('button', {
				text: 'Select all',
				cls: 'tt-link tt-select-all',
			});
			all.onclick = async () => {
				await this.plugin.selectAllTasks();
				this.render();
			};
		}
		for (const task of tasks) {
			const isOn = visible.some((t) => t.id === task.id);
			const row = list.createEl('label', { cls: 'tt-filter-item' });
			const box = row.createEl('input', { type: 'checkbox' });
			box.checked = isOn;
			box.disabled = isOn && visible.length === 1; // can't uncheck the last one
			const dot = row.createSpan({ cls: 'tt-dot' });
			dot.style.backgroundColor = task.color;
			row.createSpan({ text: task.name });

			box.onchange = async () => {
				await this.plugin.toggleTaskFilter(task.id);
				this.render();
			};
		}
	}

	openMonths() {
		this.pickerYear = this.month.year();
		this.editingTaskId = null;
		this.mode = 'months';
		this.render();
	}

	openYears() {
		this.decadeStart = Math.floor(this.month.year() / 10) * 10;
		this.editingTaskId = null;
		this.mode = 'years';
		this.render();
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
			this.render();
		};
		next.onclick = () => {
			this.pickerYear += 1;
			this.render();
		};
		title.onclick = () => {
			this.decadeStart = Math.floor(this.pickerYear / 10) * 10;
			this.mode = 'years';
			this.render();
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
				this.render();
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
			this.render();
		};
		next.onclick = () => {
			this.decadeStart += 10;
			this.render();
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
				this.render();
			};
		}
	}

	drawGrid(root: HTMLElement) {
		const grid = root.createDiv({ cls: 'tt-grid' });
		const start = this.plugin.settings.weekStartsOn;
		const visible = this.plugin.visibleTasks();

		// Exactly one task selected -> bubble heatmap instead of dots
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
			if (date === this.selected) cell.addClass('tt-selected');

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
			} else {
				cell.createDiv({ cls: 'tt-daynum', text: String(d) });

				// One small colored dot per selected task done that day (drafts included)
				const dots = cell.createDiv({ cls: 'tt-dots' });
				for (const task of visible) {
					if (this.getCount(date, task.id) > 0) {
						const dot = dots.createSpan({ cls: 'tt-dot' });
						dot.style.backgroundColor = task.color;
					}
				}
			}

			cell.onclick = () => {
				this.selected = date;
				this.render();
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
				const save = row.createEl('button', {
					text: '✓',
					cls: 'tt-step',
				});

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
							this.render();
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
					this.render();
				};

				save.onclick = commit;
				input.onkeydown = (e) => {
					if (e.key === 'Enter') commit();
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
				this.editingTaskId = task.id;
				this.render();
			};

			const minus = row.createEl('button', { text: '−', cls: 'tt-step' });
			const countEl = row.createSpan({
				cls: 'tt-count tt-count-click',
				text: String(this.getCount(this.selected, task.id)),
			});
			countEl.title = 'Click to type, scroll to change';
			const plus = row.createEl('button', { text: '+', cls: 'tt-step' });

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
					this.adjust(task.id, e.deltaY < 0 ? 1 : -1);
				},
				{ passive: false },
			);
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
			this.render();
		};

		btn.onclick = submit;
		input.onkeydown = (e) => {
			if (e.key === 'Enter') submit();
		};

		if (this.focusNewTask) {
			this.focusNewTask = false;
			input.focus();
		}
	}

	drawUnsaved(root: HTMLElement) {
		if (this.pending.size === 0) return;
		const hint = root.createDiv({ cls: 'tt-unsaved' });
		hint.createSpan({
			text: 'Unsaved · click outside to save, Esc to discard',
		});
		const discard = hint.createEl('button', {
			text: 'Discard',
			cls: 'tt-link',
		});
		discard.onclick = () => {
			this.pending.clear();
			this.render();
		};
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
			text: 'This removes the task from your calendar. Your logged history stays in the TaskTracker files but will no longer be shown.',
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
