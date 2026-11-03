const KEY = 'frequency-calendar-popup-size';

export interface SavedSize {
	w: number | null;
	h: number | null;
}

// Per device and per vault name. This is browser storage, so it never syncs through Drive.
const keyFor = (vault: string) => `${KEY}:${vault}`;

export function loadSize(vault: string): SavedSize | null {
	try {
		const raw = window.localStorage.getItem(keyFor(vault));
		if (!raw) return null;
		const d = JSON.parse(raw) as { w?: unknown; h?: unknown };
		const num = (v: unknown) =>
			typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
		return { w: num(d.w), h: num(d.h) };
	} catch {
		return null;
	}
}

// null (or both sizes empty) forgets the size
export function saveSize(vault: string, size: SavedSize | null): void {
	try {
		if (!size || (size.w === null && size.h === null)) {
			window.localStorage.removeItem(keyFor(vault));
		} else {
			window.localStorage.setItem(keyFor(vault), JSON.stringify(size));
		}
	} catch {
		// storage unavailable: the size just isn't remembered
	}
}
