import { Plugin } from 'obsidian';
import { COLORS, DEFAULT_SETTINGS, TrackerSettings } from './types';
import { LogStore } from './storage';
import { CalendarPopup } from './view';
import { TrackerSettingTab } from './settings';

export default class TaskTrackerPlugin extends Plugin {
	settings!: TrackerSettings;
	store!: LogStore;
	popup: CalendarPopup | null = null;
	ribbonEl: HTMLElement | null = null;

	async onload() {
		await this.loadSettings();
		this.store = new LogStore(this.app);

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

		this.addSettingTab(new TrackerSettingTab(this.app, this));
	}

	onunload() {
		this.popup?.close();
	}

	togglePopup() {
		if (this.popup) {
			this.popup.close(true);
			return;
		}
		this.popup = new CalendarPopup(this, this.ribbonEl, () => {
			this.popup = null;
		});
		this.popup.open();
	}

	async addTask(name: string) {
		const color =
			COLORS[this.settings.tasks.length % COLORS.length] ?? '#4f8ef7';
		this.settings.tasks.push({
			id: Date.now().toString(36),
			name,
			color,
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

	async deleteTask(id: string) {
		this.settings.tasks = this.settings.tasks.filter((t) => t.id !== id);
		await this.saveSettings();
	}

	async loadSettings() {
		const saved = await this.loadData();
		this.settings = Object.assign({}, DEFAULT_SETTINGS, saved);

		for (const task of this.settings.tasks) {
			task.color = task.color ?? '#4f8ef7';
		}
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}
