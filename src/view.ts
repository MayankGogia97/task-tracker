import { ItemView, Modal, WorkspaceLeaf, App, moment } from 'obsidian';
import type TaskTrackerPlugin from './main';

export const VIEW_TYPE = 'task-tracker-view';

export class CalendarView extends ItemView {
	plugin: TaskTrackerPlugin;
	month: moment.Moment;

	constructor(leaf: WorkspaceLeaf, plugin: TaskTrackerPlugin) {
		super(leaf);
		this.plugin = plugin;
		this.month = moment().startOf('month');
	}

	getViewType() {
		return VIEW_TYPE;
	}

	getDisplayText() {
		return 'Task Tracker';
	}

	getIcon() {
		return 'calendar-check';
	}

	async onOpen() {
		await this.render();
	}

	async render() {
		// 1. Load this month's data and total it up per day per task
		const entries = await this.plugin.store.load(
			this.month.format('YYYY-MM'),
		);
		const counts = new Map<string, number>();
		for (const e of entries) {
			const key = `${e.date}|${e.taskId}`;
			counts.set(key, (counts.get(key) ?? 0) + e.count);
		}

		// 2. Clear the page and rebuild it
		const root = this.contentEl;
		root.empty();

		// Header with prev / next buttons
		const header = root.createDiv({ cls: 'tt-header' });
		const prev = header.createEl('button', { text: '‹' });
		header.createEl('h3', { text: this.month.format('MMMM YYYY') });
		const next = header.createEl('button', { text: '›' });
		prev.onclick = () => {
			this.month.subtract(1, 'month');
			this.render();
		};
		next.onclick = () => {
			this.month.add(1, 'month');
			this.render();
		};

		// Grid
		const grid = root.createDiv({ cls: 'tt-grid' });
		const start = this.plugin.settings.weekStartsOn;

		// Weekday names
		for (let i = 0; i < 7; i++) {
			grid.createDiv({
				cls: 'tt-weekday',
				text: moment()
					.day((start + i) % 7)
					.format('ddd'),
			});
		}

		// Empty cells before the 1st of the month
		const offset = (this.month.day() - start + 7) % 7;
		for (let i = 0; i < offset; i++) {
			grid.createDiv({ cls: ['tt-day', 'tt-empty'] });
		}

		// One cell per day
		const today = moment().format('YYYY-MM-DD');
		for (let d = 1; d <= this.month.daysInMonth(); d++) {
			const date = this.month.clone().date(d).format('YYYY-MM-DD');
			const classes = ['tt-day'];
			if (date === today) classes.push('tt-today');

			const cell = grid.createDiv({ cls: classes });
			cell.createDiv({ cls: 'tt-daynum', text: String(d) });

			const badges = cell.createDiv({ cls: 'tt-badges' });
			for (const task of this.plugin.settings.tasks) {
				const n = counts.get(`${date}|${task.id}`) ?? 0;
				if (n > 0) {
					const badge = badges.createSpan({
						cls: 'tt-badge',
						text: String(n),
					});
					badge.style.backgroundColor = task.color;
				}
			}

			cell.onclick = () => {
				new DayModal(this.app, this.plugin, date, () =>
					this.render(),
				).open();
			};
		}
	}
}

class DayModal extends Modal {
	plugin: TaskTrackerPlugin;
	date: string;
	onChange: () => void;

	constructor(
		app: App,
		plugin: TaskTrackerPlugin,
		date: string,
		onChange: () => void,
	) {
		super(app);
		this.plugin = plugin;
		this.date = date;
		this.onChange = onChange;
	}

	async onOpen() {
		await this.draw();
	}

	async draw() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl('h3', { text: this.date });

		const tasks = this.plugin.settings.tasks;
		if (tasks.length === 0) {
			contentEl.createEl('p', {
				text: 'No tasks yet. Add some in the plugin settings.',
			});
			return;
		}

		const entries = await this.plugin.store.load(this.date.slice(0, 7));

		for (const task of tasks) {
			const count = entries
				.filter((e) => e.taskId === task.id && e.date === this.date)
				.reduce((sum, e) => sum + e.count, 0);

			const row = contentEl.createDiv({ cls: 'tt-row' });
			row.createSpan({ cls: 'tt-name', text: task.name });
			const minus = row.createEl('button', { text: '−' });
			row.createSpan({ cls: 'tt-count', text: String(count) });
			const plus = row.createEl('button', { text: '+' });

			minus.onclick = async () => {
				await this.plugin.store.add(task.id, this.date, -1);
				await this.draw();
			};
			plus.onclick = async () => {
				await this.plugin.store.add(task.id, this.date, 1);
				await this.draw();
			};
		}
	}

	onClose() {
		this.contentEl.empty();
		this.onChange(); // refresh the calendar behind the popup
	}
}
