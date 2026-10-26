import { Plugin } from 'obsidian';
import { DEFAULT_SETTINGS, TrackerSettings } from './types';
import { LogStore } from './storage';
import { CalendarView, VIEW_TYPE } from './view';
import { TrackerSettingTab } from './settings';

export default class TaskTrackerPlugin extends Plugin {
	settings!: TrackerSettings; // the "!" means "I'll fill this in onload"
	store!: LogStore;

	async onload() {
		await this.loadSettings();
		this.store = new LogStore(this.app);

		this.registerView(VIEW_TYPE, (leaf) => new CalendarView(leaf, this));

		this.addRibbonIcon('calendar-check', 'Open Task Tracker', () => {
			this.activateView();
		});

		this.addCommand({
			id: 'open-task-tracker',
			name: 'Open Task Tracker',
			callback: () => this.activateView(),
		});

		this.addSettingTab(new TrackerSettingTab(this.app, this));
	}

	async activateView() {
		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE);
		if (existing.length > 0) {
			this.app.workspace.revealLeaf(existing[0]);
			return;
		}
		const leaf = this.app.workspace.getLeaf('tab');
		await leaf.setViewState({ type: VIEW_TYPE, active: true });
		this.app.workspace.revealLeaf(leaf);
	}

	async loadSettings() {
		this.settings = Object.assign(
			{},
			DEFAULT_SETTINGS,
			await this.loadData(),
		);
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}
