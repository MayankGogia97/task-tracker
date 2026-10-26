export interface Task {
	id: string;
	name: string;
	color: string;
}

export interface LogEntry {
	taskId: string;
	date: string; // "2026-10-24"
	count: number;
}

export interface TrackerSettings {
	tasks: Task[];
	weekStartsOn: number; // 0 = Sunday, 1 = Monday
}

export const DEFAULT_SETTINGS: TrackerSettings = {
	tasks: [],
	weekStartsOn: 1,
};
