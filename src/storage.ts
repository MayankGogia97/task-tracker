import { App } from 'obsidian';
import { Note, LogEntry } from './types';

const OLD_FOLDER = 'TaskTracker';
const NEW_FOLDER_NAME = 'task-tracker-data';
const MONTH_FILE = /^(\d{4}-\d{2})\.json$/;
const NOTE_FILE = /^notes-(\d{4}-\d{2})\.json$/;

export class LogStore {
	app: App;
	folder: string;
	private cache = new Map<string, LogEntry[]>(); // month -> entries
	private noteCache = new Map<string, Note[]>(); // month -> notes

	constructor(app: App) {
		this.app = app;
		this.folder = `${app.vault.configDir}/${NEW_FOLDER_NAME}`;
	}

	private path(month: string): string {
		return `${this.folder}/${month}.json`; // month looks like "2026-10"
	}

	// Call when the popup or stats page opens, so Drive-synced changes show up
	clearCache(): void {
		this.cache.clear();
		this.noteCache.clear();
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

			if (await adapter.exists(target)) {
				leftBehind++;
				continue;
			}

			const text = await adapter.read(file);
			await adapter.write(target, text);

			if ((await adapter.read(target)) === text) {
				await adapter.remove(file);
			} else {
				leftBehind++;
			}
		}

		if (leftBehind === 0) {
			await adapter.rmdir(OLD_FOLDER, false);
		}
	}

	// ---------- reading ----------

	async load(month: string): Promise<LogEntry[]> {
		const hit = this.cache.get(month);
		if (hit) return hit.map((e) => ({ ...e }));

		const adapter = this.app.vault.adapter;
		const p = this.path(month);
		let entries: LogEntry[] = [];
		if (await adapter.exists(p)) {
			const data = JSON.parse(await adapter.read(p));
			// Old files are a plain array; newer ones are { version, entries }
			entries = Array.isArray(data) ? data : (data.entries ?? []);
		}
		this.cache.set(month, entries);
		return entries.map((e) => ({ ...e }));
	}

	// All months that have a data file, oldest first: ["2026-09", "2026-10"]
	async listMonths(): Promise<string[]> {
		const adapter = this.app.vault.adapter;
		if (!(await adapter.exists(this.folder))) return [];
		const listing = await adapter.list(this.folder);

		const months: string[] = [];
		for (const f of listing.files) {
			const m = MONTH_FILE.exec(f.split('/').pop() ?? '');
			if (m && m[1]) months.push(m[1]);
		}
		return months.sort();
	}

	// Entries from every month between from and to (inclusive), e.g. "2026-01" to "2026-10"
	async loadRange(from: string, to: string): Promise<LogEntry[]> {
		const months = (await this.listMonths()).filter(
			(m) => m >= from && m <= to,
		);
		const lists = await Promise.all(months.map((m) => this.load(m)));
		return lists.flat();
	}

	async loadAll(): Promise<LogEntry[]> {
		return this.loadRange('0000-00', '9999-99');
	}

	// ---------- notes ----------

	private notePath(month: string): string {
		return `${this.folder}/notes-${month}.json`;
	}

	async loadNotes(month: string): Promise<Note[]> {
		const hit = this.noteCache.get(month);
		if (hit) return hit.map((n) => ({ ...n }));

		const adapter = this.app.vault.adapter;
		const p = this.notePath(month);
		let notes: Note[] = [];
		if (await adapter.exists(p)) {
			const data = JSON.parse(await adapter.read(p));
			notes = Array.isArray(data) ? data : (data.notes ?? []);
		}
		this.noteCache.set(month, notes);
		return notes.map((n) => ({ ...n }));
	}

	// Empty text deletes the note
	async saveNote(taskId: string, date: string, text: string): Promise<void> {
		const month = date.slice(0, 7);
		const rest = (await this.loadNotes(month)).filter(
			(n) => !(n.taskId === taskId && n.date === date),
		);
		if (text.trim() !== '')
			rest.push({ taskId, date, text, updatedAt: Date.now() });

		await this.ensureFolder();
		const file = { version: 1, notes: rest };
		await this.app.vault.adapter.write(
			this.notePath(month),
			JSON.stringify(file, null, 2),
		);
		this.noteCache.set(
			month,
			rest.map((n) => ({ ...n })),
		);
	}

	// All months that have a notes file, oldest first
	async listNoteMonths(): Promise<string[]> {
		const adapter = this.app.vault.adapter;
		if (!(await adapter.exists(this.folder))) return [];
		const listing = await adapter.list(this.folder);

		const months: string[] = [];
		for (const f of listing.files) {
			const m = NOTE_FILE.exec(f.split('/').pop() ?? '');
			if (m && m[1]) months.push(m[1]);
		}
		return months.sort();
	}

	async loadAllNotes(): Promise<Note[]> {
		const months = await this.listNoteMonths();
		const lists = await Promise.all(months.map((m) => this.loadNotes(m)));
		return lists.flat();
	}

	// ---------- writing ----------

	private async save(month: string, entries: LogEntry[]): Promise<void> {
		await this.ensureFolder();
		const file = { version: 1, entries };
		await this.app.vault.adapter.write(
			this.path(month),
			JSON.stringify(file, null, 2),
		);
		this.cache.set(
			month,
			entries.map((e) => ({ ...e })),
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
