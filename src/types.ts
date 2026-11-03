export interface Task {
	id: string;
	name: string;
	color: string;
	createdAt?: string; // "2026-10-26", moves earlier if older days are logged
}

export interface LogEntry {
	taskId: string;
	date: string; // "2026-10-24"
	count: number;
}

export interface TrackerSettings {
	tasks: Task[];
	weekStartsOn: number; // 0 = Sunday, 1 = Monday
	hiddenTaskIds: string[]; // tasks deselected in the filter; empty = all shown
	statsView: 'grid' | 'table';
}

export const DEFAULT_SETTINGS: TrackerSettings = {
	tasks: [],
	weekStartsOn: 1,
	hiddenTaskIds: [],
	statsView: 'grid',
};

export const COLORS = [
	'#4f8ef7',
	'#e5534b',
	'#3fb950',
	'#d29922',
	'#a371f7',
	'#f778ba',
];

export interface Note {
	taskId: string;
	date: string; // "2026-10-26"
	text: string; // Markdown, as typed
	updatedAt: number;
}
