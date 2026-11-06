import { Plugin, moment } from 'obsidian';
import { dailyCounts, firstDate, lifetimeStats } from './stats';
import {
	COLORS,
	DEFAULT_SETTINGS,
	GraphUnit,
	Task,
	TrackerSettings,
} from './types';
import { LogStore } from './storage';
import { CalendarPopup } from './view';
import { TrackerSettingTab } from './settings';
import { StatsView, VIEW_TYPE_STATS } from './stats-view';
import { NotesView, VIEW_TYPE_NOTES } from './notes-view';
import { GraphView, VIEW_TYPE_GRAPH } from './graph-view';

export default class TaskTrackerPlugin extends Plugin {
	settings!: TrackerSettings;
	store!: LogStore;
	popup: CalendarPopup | null = null;
	pendingNote: { taskId: string; date: string } | null = null; // a note the Notes page should show when it opens
	ribbonEl: HTMLElement | null = null;

	async onload() {
		await this.loadSettings();
		this.store = new LogStore(this.app);
		await this.syncCreatedAt();

		this.ribbonEl = this.addRibbonIcon(
			'calendar-check',
			'Task Tracker',
			() => {
				this.togglePopup();
			},
		);

		this.addCommand({
			id: 'open-task-tracker',
			name: 'Open Task Tracker',
			callback: () => this.togglePopup(),
		});

		this.addCommand({
			id: 'debug-stats',
			name: 'Debug: log stats to console',
			callback: async () => {
				this.store.clearCache();
				const entries = await this.store.loadAll();
				const today = moment().format('YYYY-MM-DD');
				for (const task of this.settings.tasks) {
					const counts = dailyCounts(entries, task.id);
					console.log(
						task.name,
						task.createdAt,
						lifetimeStats(
							counts,
							task.createdAt,
							today,
							this.settings.weekStartsOn,
						),
					);
				}
			},
		});

		this.registerView(VIEW_TYPE_STATS, (leaf) => new StatsView(leaf, this));

		this.addCommand({
			id: 'open-stats',
			name: 'Open stats',
			callback: () => {
				void this.openStats();
			},
		});

		this.registerView(VIEW_TYPE_NOTES, (leaf) => new NotesView(leaf, this));

		this.addCommand({
			id: 'open-notes',
			name: 'Open notes',
			callback: () => {
				void this.openNotes();
			},
		});

		this.registerView(VIEW_TYPE_GRAPH, (leaf) => new GraphView(leaf, this));

		this.addCommand({
			id: 'open-graph',
			name: 'Open graph',
			callback: () => {
				void this.openGraph();
			},
		});

		this.addSettingTab(new TrackerSettingTab(this.app, this));
	}

	onunload() {
		this.popup?.close();
	}

	createPopup(): CalendarPopup {
		const popup = new CalendarPopup(this, this.ribbonEl, () => {
			if (this.popup === popup) this.popup = null;
		});
		this.popup = popup;
		return popup;
	}

	togglePopup() {
		if (this.popup && !this.popup.closed) {
			void this.popup.close(true); // clicking the ribbon icon again saves, like clicking outside
			return;
		}
		void this.createPopup().open();
	}

	// Opens the ribbon popup on a given day (used by the notes and graph pages).
	// If it's already open it moves in place, with no closing and no flashing.
	async openCalendarOn(date: string) {
		const open = this.popup;
		if (open && !open.closed) {
			open.goTo(date);
			return;
		}
		const popup = this.createPopup();
		popup.selected = date;
		popup.month = moment(date).startOf('month');
		await popup.open();
	}

	async openStats() {
		// Save any unsaved counts first, so the stats match what you saw on the calendar
		if (this.popup) await this.popup.close(true);

		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_STATS)[0];
		if (existing) {
			await this.app.workspace.revealLeaf(existing);
			return;
		}
		const leaf = this.app.workspace.getLeaf('tab');
		await leaf.setViewState({ type: VIEW_TYPE_STATS, active: true });
		await this.app.workspace.revealLeaf(leaf);
	}

	async openNotes() {
		// Save any unsaved counts first, like the stats page does
		if (this.popup) await this.popup.close(true);

		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_NOTES)[0];
		if (existing) {
			await this.app.workspace.revealLeaf(existing);
			return;
		}
		const leaf = this.app.workspace.getLeaf('tab');
		await leaf.setViewState({ type: VIEW_TYPE_NOTES, active: true });
		await this.app.workspace.revealLeaf(leaf);
	}

	// Opens the Notes page with one note in view (used by the graph's note markers)
	async openNote(taskId: string, date: string) {
		if (this.popup) await this.popup.close(true);

		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_NOTES)[0];
		if (existing) {
			await this.app.workspace.revealLeaf(existing);
			const view = existing.view;
			if (view instanceof NotesView) {
				view.focus(taskId, date);
				return;
			}
			this.pendingNote = { taskId, date }; // the view isn't loaded yet; it picks this up when it opens
			return;
		}

		this.pendingNote = { taskId, date };
		const leaf = this.app.workspace.getLeaf('tab');
		await leaf.setViewState({ type: VIEW_TYPE_NOTES, active: true });
		await this.app.workspace.revealLeaf(leaf);
	}

	async openGraph() {
		// Save any unsaved counts first, like the stats page does
		if (this.popup) await this.popup.close(true);

		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_GRAPH)[0];
		if (existing) {
			await this.app.workspace.revealLeaf(existing);
			return;
		}
		const leaf = this.app.workspace.getLeaf('tab');
		await leaf.setViewState({ type: VIEW_TYPE_GRAPH, active: true });
		await this.app.workspace.revealLeaf(leaf);
	}

	async addTask(name: string) {
		const color =
			COLORS[this.settings.tasks.length % COLORS.length] ?? '#4f8ef7';
		this.settings.tasks.push({
			id: Date.now().toString(36),
			name,
			color,
			createdAt: moment().format('YYYY-MM-DD'),
		});
		await this.saveSettings();
	}

	async updateTask(id: string, changes: { name?: string; color?: string }) {
		const task = this.settings.tasks.find((t) => t.id === id);
		if (!task) return;
		if (changes.name) task.name = changes.name;
		if (changes.color) task.color = changes.color;
		await this.saveSettings();
	}

	visibleTasks(): Task[] {
		return this.settings.tasks.filter(
			(t) => !this.settings.hiddenTaskIds.includes(t.id),
		);
	}

	async toggleTaskFilter(id: string) {
		const hidden = this.settings.hiddenTaskIds;
		const i = hidden.indexOf(id);
		if (i >= 0) {
			hidden.splice(i, 1); // select it
		} else if (this.visibleTasks().length > 1) {
			hidden.push(id); // deselect it, but never the last one
		}
		await this.saveSettings();
	}

	async selectAllTasks() {
		this.settings.hiddenTaskIds = [];
		await this.saveSettings();
	}

	async deleteTask(id: string) {
		this.settings.tasks = this.settings.tasks.filter((t) => t.id !== id);
		this.settings.hiddenTaskIds = this.settings.hiddenTaskIds.filter(
			(hid) => this.settings.tasks.some((t) => t.id === hid),
		);
		if (this.visibleTasks().length === 0) this.settings.hiddenTaskIds = [];
		await this.saveSettings();
	}

	// Saves count drafts, and moves createdAt earlier if an older day was logged
	async saveCounts(
		changes: { taskId: string; date: string; count: number }[],
	) {
		if (changes.length === 0) return;
		await this.store.setMany(changes);

		let changed = false;
		for (const c of changes) {
			if (c.count <= 0) continue;
			const task = this.settings.tasks.find((t) => t.id === c.taskId);
			if (!task) continue;
			if (!task.createdAt || c.date < task.createdAt) {
				task.createdAt = c.date;
				changed = true;
			}
		}
		if (changed) await this.saveSettings();
	}

	// Fills in createdAt for older tasks, and pulls it earlier if the logs go further back
	async syncCreatedAt() {
		const entries = await this.store.loadAll();
		const today = moment().format('YYYY-MM-DD');
		let changed = false;

		for (const task of this.settings.tasks) {
			const first = firstDate(dailyCounts(entries, task.id));
			if (!task.createdAt) {
				task.createdAt = first ?? today;
				changed = true;
			} else if (first && first < task.createdAt) {
				task.createdAt = first;
				changed = true;
			}
		}
		if (changed) await this.saveSettings();
	}

	async loadSettings() {
		const saved = await this.loadData();
		this.settings = Object.assign({}, DEFAULT_SETTINGS, saved);
		this.settings.hiddenTaskIds = [...(this.settings.hiddenTaskIds ?? [])];
		if (!['compact', 'comfortable'].includes(this.settings.popupSize)) {
			this.settings.popupSize = 'compact'; // also catches the removed "large"
		}
		if (
			!['all', 'week', 'month', 'year'].includes(this.settings.statsMode)
		) {
			this.settings.statsMode = 'month';
		}
		for (const task of this.settings.tasks) {
			task.color = task.color ?? '#4f8ef7';
		}
		if (
			!['all', 'week', 'month', 'year'].includes(this.settings.notesMode)
		) {
			this.settings.notesMode = 'all';
		}
		if (typeof this.settings.notesAnchor !== 'string')
			this.settings.notesAnchor = '';
		if (typeof this.settings.notesSearch !== 'string')
			this.settings.notesSearch = '';

		const graphUnits: GraphUnit[] = ['day', 'week', 'month', 'year'];
		if (!graphUnits.includes(this.settings.graphUnit))
			this.settings.graphUnit = 'week';
		const ranges = Object.assign(
			{},
			DEFAULT_SETTINGS.graphRanges,
			this.settings.graphRanges,
		);
		for (const u of graphUnits) {
			const v = ranges[u];
			if (!Number.isInteger(v) || v < 0 || v > 2000)
				ranges[u] = DEFAULT_SETTINGS.graphRanges[u];
		}
		this.settings.graphRanges = ranges;
		if (typeof this.settings.graphAnchor !== 'string')
			this.settings.graphAnchor = '';
		if (!['line', 'bar'].includes(this.settings.graphType))
			this.settings.graphType = 'line';
		if (typeof this.settings.graphNormalize !== 'boolean')
			this.settings.graphNormalize = false;
		if (typeof this.settings.graphNotes !== 'boolean')
			this.settings.graphNotes = true;
		if (typeof this.settings.graphSmooth !== 'boolean')
			this.settings.graphSmooth = true;
		if (!/^\d{4}-\d{2}-\d{2}$/.test(this.settings.statsAnchor ?? ''))
			this.settings.statsAnchor = '';
		if (!/^\d{4}-\d{2}$/.test(this.settings.popupMonth ?? ''))
			this.settings.popupMonth = '';
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}
