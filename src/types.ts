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

export type PopupSize = 'compact' | 'comfortable';
export type StatsMode = 'all' | 'week' | 'month' | 'year';

export interface TrackerSettings {
	tasks: Task[];
	weekStartsOn: number;
	hiddenTaskIds: string[];
	statsView: 'grid' | 'table';
	statsMode: StatsMode;
	popupSize: PopupSize;
	notesMode: StatsMode;
	notesAnchor: string; // "" = follow today, otherwise a date inside the period on screen
	notesSearch: string;
}

export const DEFAULT_SETTINGS: TrackerSettings = {
	tasks: [],
	weekStartsOn: 1,
	hiddenTaskIds: [],
	statsView: 'grid',
	statsMode: 'month',
	popupSize: 'compact',
	notesMode: 'all',
	notesAnchor: '',
	notesSearch: '',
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
