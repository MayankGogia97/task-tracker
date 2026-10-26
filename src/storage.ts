import { App } from 'obsidian';
import { LogEntry } from './types';

const OLD_FOLDER = 'TaskTracker';
const NEW_FOLDER_NAME = 'task-tracker-data';

export class LogStore {
	app: App;
	folder: string;

	constructor(app: App) {
		this.app = app;
		// configDir is ".obsidian" unless you've renamed it
		this.folder = `${app.vault.configDir}/${NEW_FOLDER_NAME}`;
	}

	private path(month: string): string {
		return `${this.folder}/${month}.json`; // month looks like "2026-10"
	}

	private async ensureFolder(): Promise<void> {
		const adapter = this.app.vault.adapter;
		if (!(await adapter.exists(this.folder))) {
			await adapter.mkdir(this.folder);
		}
	}

	// Moves files from the old visible TaskTracker folder. Safe to run every start.
	async migrateOldFolder(): Promise<void> {
		const adapter = this.app.vault.adapter;
		if (!(await adapter.exists(OLD_FOLDER))) return;

		const listing = await adapter.list(OLD_FOLDER);
		await this.ensureFolder();

		let leftBehind = listing.folders.length;
		for (const file of listing.files) {
			const name = file.split('/').pop();
			if (!name || !name.endsWith('.json')) {
				leftBehind++;
				continue;
			}
			const target = `${this.folder}/${name}`;

			// Never overwrite data that already exists in the new location
			if (await adapter.exists(target)) {
				leftBehind++;
				continue;
			}

			const text = await adapter.read(file);
			await adapter.write(target, text);

			// Only delete the original after confirming the copy is identical
			if ((await adapter.read(target)) === text) {
				await adapter.remove(file);
			} else {
				leftBehind++;
			}
		}

		// Remove the old folder only if it's now empty
		if (leftBehind === 0) {
			await adapter.rmdir(OLD_FOLDER, false);
		}
	}

	async load(month: string): Promise<LogEntry[]> {
		const adapter = this.app.vault.adapter;
		const p = this.path(month);
		if (!(await adapter.exists(p))) return [];
		const data = JSON.parse(await adapter.read(p));
		// Old files are a plain array; newer ones are { version, entries }
		return Array.isArray(data) ? data : data.entries;
	}

	private async save(month: string, entries: LogEntry[]): Promise<void> {
		await this.ensureFolder();
		const file = { version: 1, entries };
		await this.app.vault.adapter.write(
			this.path(month),
			JSON.stringify(file, null, 2),
		);
	}

	// delta is +1 or -1
	async add(taskId: string, date: string, delta: number): Promise<void> {
		const month = date.slice(0, 7);
		const entries = await this.load(month);
		const existing = entries.find(
			(e) => e.taskId === taskId && e.date === date,
		);

		if (existing) {
			existing.count += delta;
		} else if (delta > 0) {
			entries.push({ taskId, date, count: delta });
		}

		await this.save(
			month,
			entries.filter((e) => e.count > 0),
		);
	}

	// Sets exact counts for many task/date pairs at once (one file write per month)
	async setMany(
		changes: { taskId: string; date: string; count: number }[],
	): Promise<void> {
		const byMonth = new Map<string, typeof changes>();
		for (const c of changes) {
			const month = c.date.slice(0, 7);
			const list = byMonth.get(month) ?? [];
			list.push(c);
			byMonth.set(month, list);
		}

		for (const [month, list] of byMonth) {
			let entries = await this.load(month);
			for (const c of list) {
				entries = entries.filter(
					(e) => !(e.taskId === c.taskId && e.date === c.date),
				);
				if (c.count > 0) {
					entries.push({
						taskId: c.taskId,
						date: c.date,
						count: c.count,
					});
				}
			}
			await this.save(month, entries);
		}
	}
}
