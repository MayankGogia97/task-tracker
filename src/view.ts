import { App, Modal, Platform, moment, setIcon } from 'obsidian';
import type TaskTrackerPlugin from './main';
import { COLORS, LogEntry } from './types';

export class CalendarPopup {
	plugin: TaskTrackerPlugin;
	anchor: HTMLElement | null;
	onClosed: () => void;
	el: HTMLDivElement;
	month: moment.Moment;
	selected: string; // the day shown in the panel, "2026-10-26"
	focusNewTask = false;
	editingTaskId: string | null = null;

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

	close() {
		document.removeEventListener('pointerdown', this.onOutside, true);
		document.removeEventListener('keydown', this.onKey, true);
		this.el.remove();
		this.onClosed();
	}

	// Close when you click anywhere outside the popup (or its button)
	onOutside = (e: Event) => {
		const target = e.target as HTMLElement;
		if (this.el.contains(target)) return;
		if (this.anchor && this.anchor.contains(target)) return;
		if (target.closest?.('.modal-container')) return; // clicks inside the confirm dialog
		this.close();
	};

	onKey = (e: KeyboardEvent) => {
		if (e.key !== 'Escape') return;
		if (document.querySelector('.modal-container')) return; // let the dialog handle it
		if (this.editingTaskId) {
			this.editingTaskId = null;
			this.render();
			return;
		}
		this.close();
	};

	// Put the popup next to the button (or in the middle on mobile)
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

	async render() {
		const viewMonth = this.month.format('YYYY-MM');
		const selMonth = this.selected.slice(0, 7);

		// Load the month on screen, and the selected day's month if different
		const entries = await this.plugin.store.load(viewMonth);
		const selEntries =
			selMonth === viewMonth
				? entries
				: await this.plugin.store.load(selMonth);

		// Total per day per task: "2026-10-26|taskid" -> 3
		const counts = new Map<string, number>();
		for (const e of entries) {
			const key = `${e.date}|${e.taskId}`;
			counts.set(key, (counts.get(key) ?? 0) + e.count);
		}

		const root = this.el;
		root.empty();

		this.drawHeader(root);
		this.drawGrid(root, counts);
		this.drawDayPanel(root, selEntries);
		this.drawAddTask(root);

		this.position();
	}

	drawHeader(root: HTMLElement) {
		const header = root.createDiv({ cls: 'tt-header' });
		const prev = header.createEl('button', { text: '‹', cls: 'tt-nav' });
		header.createDiv({
			cls: 'tt-title',
			text: this.month.format('MMMM YYYY'),
		});
		const next = header.createEl('button', { text: '›', cls: 'tt-nav' });

		prev.onclick = () => {
			this.month.subtract(1, 'month');
			this.render();
		};
		next.onclick = () => {
			this.month.add(1, 'month');
			this.render();
		};
	}

	drawGrid(root: HTMLElement, counts: Map<string, number>) {
		const grid = root.createDiv({ cls: 'tt-grid' });
		const start = this.plugin.settings.weekStartsOn;

		// Weekday letters
		for (let i = 0; i < 7; i++) {
			grid.createDiv({
				cls: 'tt-weekday',
				text: moment()
					.day((start + i) % 7)
					.format('dd'),
			});
		}

		// Empty cells before the 1st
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

			cell.createDiv({ cls: 'tt-daynum', text: String(d) });

			// One small colored dot per task done that day
			const dots = cell.createDiv({ cls: 'tt-dots' });
			for (const task of this.plugin.settings.tasks) {
				if ((counts.get(`${date}|${task.id}`) ?? 0) > 0) {
					const dot = dots.createSpan({ cls: 'tt-dot' });
					dot.style.backgroundColor = task.color;
				}
			}

			cell.onclick = () => {
				this.selected = date;
				this.render();
			};
		}
	}

	drawDayPanel(root: HTMLElement, selEntries: LogEntry[]) {
		const panel = root.createDiv({ cls: 'tt-panel' });
		panel.createDiv({
			cls: 'tt-panel-title',
			text: moment(this.selected).format('dddd, D MMMM'),
		});

		const tasks = this.plugin.settings.tasks;
		if (tasks.length === 0) {
			panel.createDiv({
				cls: 'tt-hint',
				text: 'No tasks yet. Add your first one below.',
			});
			return;
		}

		for (const task of tasks) {
			const row = panel.createDiv({ cls: 'tt-row' });
			const dot = row.createSpan({ cls: 'tt-dot' });
			dot.style.backgroundColor = task.color;

			// --- Edit mode: name, color swatches, save ---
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

				// Swatch strip under the row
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

				// Any color you like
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
			const count = selEntries
				.filter((e) => e.taskId === task.id && e.date === this.selected)
				.reduce((sum, e) => sum + e.count, 0);

			row.createSpan({ cls: 'tt-name', text: task.name });

			const edit = row.createEl('button', { cls: 'tt-icon-btn' });
			setIcon(edit, 'pencil');
			edit.ariaLabel = 'Rename task';
			edit.onclick = () => {
				this.editingTaskId = task.id;
				this.render();
			};

			const minus = row.createEl('button', { text: '−', cls: 'tt-step' });
			row.createSpan({ cls: 'tt-count', text: String(count) });
			const plus = row.createEl('button', { text: '+', cls: 'tt-step' });

			minus.onclick = async () => {
				await this.plugin.store.add(task.id, this.selected, -1);
				this.render();
			};
			plus.onclick = async () => {
				await this.plugin.store.add(task.id, this.selected, 1);
				this.render();
			};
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
			this.focusNewTask = true; // so you can type the next one straight away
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

		// Unlocks only on an exact match (case-sensitive, like GitHub)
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
