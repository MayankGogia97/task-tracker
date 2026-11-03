import { App, PluginSettingTab, Setting } from 'obsidian';
import type TaskTrackerPlugin from './main';
import type { PopupSize } from './types';

export class TrackerSettingTab extends PluginSettingTab {
	plugin: TaskTrackerPlugin;

	constructor(app: App, plugin: TaskTrackerPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl).setName('Week starts on').addDropdown((dd) =>
			dd
				.addOption('1', 'Monday')
				.addOption('0', 'Sunday')
				.setValue(String(this.plugin.settings.weekStartsOn))
				.onChange(async (value) => {
					this.plugin.settings.weekStartsOn = Number(value);
					await this.plugin.saveSettings();
				}),
		);

		new Setting(containerEl)
			.setName('Calendar size')
			.setDesc(
				'Size of the calendar popup. Applies the next time you open it.',
			)
			.addDropdown((dd) =>
				dd
					.addOption('compact', 'Compact')
					.addOption('comfortable', 'Comfortable')
					.addOption('large', 'Large')
					.setValue(this.plugin.settings.popupSize)
					.onChange(async (value) => {
						this.plugin.settings.popupSize = value as PopupSize;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl).setName('Tasks').setHeading();

		// Existing tasks
		for (const task of this.plugin.settings.tasks) {
			new Setting(containerEl)
				.setName(task.name)
				.addColorPicker((cp) =>
					cp.setValue(task.color).onChange(async (value) => {
						task.color = value;
						await this.plugin.saveSettings();
					}),
				)
				.addExtraButton((btn) =>
					btn
						.setIcon('trash')
						.setTooltip('Delete task')
						.onClick(async () => {
							this.plugin.settings.tasks =
								this.plugin.settings.tasks.filter(
									(t) => t.id !== task.id,
								);
							await this.plugin.saveSettings();
							this.display(); // redraw the list
						}),
				);
		}

		// Add a new task
		let newName = '';
		new Setting(containerEl)
			.setName('New task')
			.addText((text) =>
				text.setPlaceholder('e.g. Gym').onChange((value) => {
					newName = value;
				}),
			)
			.addButton((btn) =>
				btn
					.setButtonText('Add')
					.setCta()
					.onClick(async () => {
						const name = newName.trim();
						if (!name) return;
						this.plugin.settings.tasks.push({
							id: Date.now().toString(36),
							name,
							color: '#4f8ef7',
						});
						await this.plugin.saveSettings();
						this.display();
					}),
			);
	}
}
