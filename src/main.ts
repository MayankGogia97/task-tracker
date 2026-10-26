import { Plugin } from 'obsidian';
import { DEFAULT_SETTINGS, TrackerSettings } from './types';
import { LogStore } from './storage';
import { CalendarPopup } from './view';
import { TrackerSettingTab } from './settings';

const COLORS = [
	'#4f8ef7',
	'#e5534b',
	'#3fb950',
	'#d29922',
	'#a371f7',
	'#f778ba',
];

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
			this.popup.close();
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

	async renameTask(id: string, name: string) {
		const task = this.settings.tasks.find((t) => t.id === id);
		if (!task) return;
		task.name = name;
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
