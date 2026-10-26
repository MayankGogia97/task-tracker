import { App } from 'obsidian';
import { LogEntry } from './types';

const FOLDER = 'TaskTracker';

export class LogStore {
	app: App;

	constructor(app: App) {
		this.app = app;
	}

	private path(month: string): string {
		return `${FOLDER}/${month}.json`; // month looks like "2026-10"
	}

	async load(month: string): Promise<LogEntry[]> {
		const adapter = this.app.vault.adapter;
		const p = this.path(month);
		if (!(await adapter.exists(p))) return [];
		const text = await adapter.read(p);
		return JSON.parse(text);
	}

	private async save(month: string, entries: LogEntry[]): Promise<void> {
		const adapter = this.app.vault.adapter;
		if (!(await adapter.exists(FOLDER))) {
			await adapter.mkdir(FOLDER);
		}
		await adapter.write(this.path(month), JSON.stringify(entries, null, 2));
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

		const cleaned = entries.filter((e) => e.count > 0);
		await this.save(month, cleaned);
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
