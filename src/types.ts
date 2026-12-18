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
export type GraphUnit = 'day' | 'week' | 'month' | 'year';
export type GraphType = 'line' | 'bar';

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
	graphUnit: GraphUnit;
	graphRanges: Record<GraphUnit, number>; // buckets shown per unit; 0 = all
	graphAnchor: string; // "" = the window ends now, otherwise a date inside its last bucket
	graphType: GraphType;
	graphNormalize: boolean;
	graphNotes: boolean;
	graphSmooth: boolean;
	statsAnchor: string; // "" = the stats page follows today, otherwise a date inside the period on screen
	popupMonth: string; // "" = the popup opens on the current month, otherwise "YYYY-MM"
	graphMilestones: boolean;
	graphMilestoneStep: number; // a line marks each multiple of this in a task's running total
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
	graphUnit: 'week',
	graphRanges: { day: 30, week: 12, month: 12, year: 0 },
	graphAnchor: '',
	graphType: 'line',
	graphNormalize: false,
	graphNotes: true,
	graphSmooth: false,
	statsAnchor: '',
	popupMonth: '',
	graphMilestones: true,
	graphMilestoneStep: 100,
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
