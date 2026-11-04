import { LogEntry } from './types';

const DAY_MS = 86400000;

export type Unit = 'week' | 'month' | 'year';

export interface Period {
	start: string; // "2026-10-01"
	end: string; // "2026-10-31"
}

export interface Max {
	value: number;
	keys: string[]; // every tie: days "2026-10-05", weeks (start date) or months "2026-10"
}

export interface PeriodStats {
	period: Period;
	total: number;
	windowDays: number; // days actually counted (see periodStats)
	daysActive: number; // days with at least one completion
	perDay: number;
	perWeekAll: number; // total / (windowDays / 7)
	perWeekActive: number; // total / weeks that had a completion
	perMonthAll: number; // total / fractional months in the window
	perMonthActive: number; // total / months that had a completion
	activeWeeks: number;
	activeMonths: number;
	maxDay: Max;
	maxWeek: Max;
	maxMonth: Max;
}

export interface DateRange {
	start: string;
	end: string;
}

export interface Streak {
	current: number;
	longest: number;
	currentRange: DateRange | null; // null if the streak isn't running
	longestRanges: DateRange[]; // every run that reached the longest length, oldest first
}

export interface Streaks {
	daily: Streak;
	weekly: Streak;
}

export interface LifetimeStats extends PeriodStats {
	inception: string; // earlier of createdAt and the first log
	lastRecord: string;
	endIsToday: boolean; // show "Today" instead of the date
	streaks: Streaks;
}

// ---------- date helpers ----------

export function dayNum(date: string): number {
	const [y, m, d] = date.split('-').map(Number);
	return Math.floor(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1) / DAY_MS);
}

export function dateStr(n: number): string {
	return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

function weekStartNum(n: number, weekStartsOn: number): number {
	const dow = new Date(n * DAY_MS).getUTCDay(); // 0 = Sunday
	return n - ((dow - weekStartsOn + 7) % 7);
}

function monthStartNum(n: number): number {
	const d = new Date(n * DAY_MS);
	return Math.floor(
		Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / DAY_MS,
	);
}

function monthEndNum(n: number): number {
	const d = new Date(n * DAY_MS);
	return Math.floor(
		Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0) / DAY_MS,
	);
}

// ---------- periods ----------

export function periodOf(
	date: string,
	unit: Unit,
	weekStartsOn: number,
): Period {
	const n = dayNum(date);
	if (unit === 'week') {
		const s = weekStartNum(n, weekStartsOn);
		return { start: dateStr(s), end: dateStr(s + 6) };
	}
	if (unit === 'month') {
		return {
			start: dateStr(monthStartNum(n)),
			end: dateStr(monthEndNum(n)),
		};
	}
	const y = new Date(n * DAY_MS).getUTCFullYear();
	return { start: `${y}-01-01`, end: `${y}-12-31` };
}

// delta = -1 for the previous period, +1 for the next
export function shiftPeriod(
	period: Period,
	unit: Unit,
	delta: number,
	weekStartsOn: number,
): Period {
	const n = dayNum(period.start);
	if (unit === 'week') {
		return periodOf(dateStr(n + 7 * delta), 'week', weekStartsOn);
	}
	const d = new Date(n * DAY_MS);
	if (unit === 'month') {
		const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + delta, 1);
		return periodOf(
			dateStr(Math.floor(next / DAY_MS)),
			'month',
			weekStartsOn,
		);
	}
	const next = Date.UTC(d.getUTCFullYear() + delta, 0, 1);
	return periodOf(dateStr(Math.floor(next / DAY_MS)), 'year', weekStartsOn);
}

// ---------- counts ----------

// date -> total for one task (days with a total of 0 are left out)
export function dailyCounts(
	entries: LogEntry[],
	taskId: string,
): Map<string, number> {
	const map = new Map<string, number>();
	for (const e of entries) {
		if (e.taskId !== taskId) continue;
		map.set(e.date, (map.get(e.date) ?? 0) + e.count);
	}
	for (const [date, n] of map) {
		if (n <= 0) map.delete(date);
	}
	return map;
}

export function firstDate(counts: Map<string, number>): string | undefined {
	let best: string | undefined;
	for (const d of counts.keys()) if (best === undefined || d < best) best = d;
	return best;
}

export function lastDate(counts: Map<string, number>): string | undefined {
	let best: string | undefined;
	for (const d of counts.keys()) if (best === undefined || d > best) best = d;
	return best;
}

function maxOf(buckets: Map<string, number>): Max {
	let value = 0;
	let keys: string[] = [];
	for (const [k, v] of buckets) {
		if (v > value) {
			value = v;
			keys = [k];
		} else if (v === value && v > 0) {
			keys.push(k);
		}
	}
	return { value, keys: keys.sort() };
}

// How many months a stretch of days covers, counting partial months as fractions
function monthsSpanned(fromN: number, toN: number): number {
	if (toN < fromN) return 0;
	let total = 0;
	let cur = monthStartNum(fromN);
	while (cur <= toN) {
		const end = monthEndNum(cur);
		const overlap = Math.min(end, toN) - Math.max(cur, fromN) + 1;
		total += overlap / (end - cur + 1);
		cur = end + 1;
	}
	return total;
}

// ---------- stats for one period ----------

// Averaging window = from the later of (period start, first entry)
//                    to the earlier of (period end, today).
// So the current period divides by days so far, and days before the task's
// first entry never drag the average down.
export function periodStats(
	counts: Map<string, number>,
	period: Period,
	today: string,
	weekStartsOn: number,
): PeriodStats {
	const startN = dayNum(period.start);
	const endN = dayNum(period.end);
	const todayN = dayNum(today);

	const first = firstDate(counts);
	const winStart =
		first === undefined ? startN : Math.max(startN, dayNum(first));
	const winEnd = Math.min(endN, todayN);
	const windowDays =
		first === undefined ? 0 : Math.max(0, winEnd - winStart + 1);

	let total = 0;
	const dayBuckets = new Map<string, number>();
	const weekBuckets = new Map<string, number>(); // key = week start date
	const monthBuckets = new Map<string, number>(); // key = "YYYY-MM"

	for (const [date, n] of counts) {
		const dn = dayNum(date);
		if (dn < startN || dn > endN) continue;
		total += n;
		dayBuckets.set(date, n);

		const w = dateStr(weekStartNum(dn, weekStartsOn));
		weekBuckets.set(w, (weekBuckets.get(w) ?? 0) + n);

		const m = date.slice(0, 7);
		monthBuckets.set(m, (monthBuckets.get(m) ?? 0) + n);
	}

	const activeWeeks = weekBuckets.size;
	const activeMonths = monthBuckets.size;
	const monthsAll = monthsSpanned(winStart, winEnd);

	return {
		period,
		total,
		windowDays,
		daysActive: dayBuckets.size,
		perDay: windowDays > 0 ? total / windowDays : 0,
		perWeekAll: windowDays > 0 ? total / Math.max(1, windowDays / 7) : 0,
		perWeekActive: activeWeeks > 0 ? total / activeWeeks : 0,
		perMonthAll:
			monthsAll > 0 && windowDays > 0
				? total / Math.max(1, monthsAll)
				: 0,
		perMonthActive: activeMonths > 0 ? total / activeMonths : 0,
		activeWeeks,
		activeMonths,
		maxDay: maxOf(dayBuckets),
		maxWeek: maxOf(weekBuckets),
		maxMonth: maxOf(monthBuckets),
	};
}

// ---------- streaks ----------

// keys are day numbers (step 1) or week-start day numbers (step 7);
// span is how many days one key covers (1 for a day, 7 for a week)
function streakOf(
	keys: number[],
	step: number,
	nowKey: number,
	span: number,
): Streak {
	const sorted = [...new Set(keys)]
		.filter((k) => k <= nowKey)
		.sort((a, b) => a - b);
	if (sorted.length === 0) {
		return {
			current: 0,
			longest: 0,
			currentRange: null,
			longestRanges: [],
		};
	}

	// Split the keys into runs of consecutive periods
	const runs: { from: number; to: number; len: number }[] = [];
	let from = sorted[0] as number;
	let prev = from;
	let len = 1;
	for (const k of sorted.slice(1)) {
		if (k - prev === step) {
			len++;
		} else {
			runs.push({ from, to: prev, len });
			from = k;
			len = 1;
		}
		prev = k;
	}
	runs.push({ from, to: prev, len });

	const toRange = (r: { from: number; to: number }): DateRange => ({
		start: dateStr(r.from),
		end: dateStr(r.to + span - 1),
	});

	const longest = Math.max(...runs.map((r) => r.len));
	const last = runs[runs.length - 1] as {
		from: number;
		to: number;
		len: number;
	};

	// The latest run is still alive if it ends today (or this week) or the one just before
	const alive = last.to >= nowKey - step;

	return {
		current: alive ? last.len : 0,
		longest,
		currentRange: alive ? toRange(last) : null,
		longestRanges: runs.filter((r) => r.len === longest).map(toRange),
	};
}
export function streaks(
	counts: Map<string, number>,
	today: string,
	weekStartsOn: number,
): Streaks {
	const todayN = dayNum(today);
	const days = [...counts.keys()].map(dayNum);
	const weeks = days.map((n) => weekStartNum(n, weekStartsOn));
	return {
		daily: streakOf(days, 1, todayN, 1),
		weekly: streakOf(weeks, 7, weekStartNum(todayN, weekStartsOn), 7),
	};
}

// ---------- the "All" view ----------

// Whole history of one task. Returns null if the task has no logs yet.
export function lifetimeStats(
	counts: Map<string, number>,
	createdAt: string | undefined,
	today: string,
	weekStartsOn: number,
): LifetimeStats | null {
	const first = firstDate(counts);
	const last = lastDate(counts);
	if (!first || !last) return null;

	const inception = createdAt && createdAt < first ? createdAt : first;
	const stats = periodStats(
		counts,
		{ start: inception, end: last },
		today,
		weekStartsOn,
	);

	return {
		...stats,
		inception,
		lastRecord: last,
		endIsToday: last === today,
		streaks: streaks(counts, today, weekStartsOn),
	};
}

// ---------- buckets for the graph page ----------

export type BucketUnit = 'day' | Unit;

export function bucketStart(
	date: string,
	unit: BucketUnit,
	weekStartsOn: number,
): string {
	return unit === 'day' ? date : periodOf(date, unit, weekStartsOn).start;
}

export function bucketEnd(
	start: string,
	unit: BucketUnit,
	weekStartsOn: number,
): string {
	return unit === 'day' ? start : periodOf(start, unit, weekStartsOn).end;
}

// delta = -1 for the previous bucket, +1 for the next
export function shiftBucket(
	start: string,
	unit: BucketUnit,
	delta: number,
	weekStartsOn: number,
): string {
	if (unit === 'day') return dateStr(dayNum(start) + delta);
	return shiftPeriod(
		periodOf(start, unit, weekStartsOn),
		unit,
		delta,
		weekStartsOn,
	).start;
}

// Every bucket start from `from` to `to`, inclusive
export function bucketList(
	from: string,
	to: string,
	unit: BucketUnit,
	weekStartsOn: number,
): string[] {
	const out: string[] = [];
	let cur = from;
	while (cur <= to && out.length < 5000) {
		out.push(cur);
		cur = shiftBucket(cur, unit, 1, weekStartsOn);
	}
	return out;
}

// bucket start -> total, for one task's daily counts
export function bucketTotals(
	counts: Map<string, number>,
	unit: BucketUnit,
	weekStartsOn: number,
): Map<string, number> {
	const out = new Map<string, number>();
	for (const [date, n] of counts) {
		const k = bucketStart(date, unit, weekStartsOn);
		out.set(k, (out.get(k) ?? 0) + n);
	}
	return out;
}
