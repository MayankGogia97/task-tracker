import { getIconIds } from 'obsidian';

// First meaningful line of a Markdown note, as plain text, for previews
export function plainPreview(markdown: string, max = 80): string {
	const line =
		markdown
			.split('\n')
			.map((l) => l.trim())
			.find((l) => l !== '') ?? '';

	const text = line
		.replace(/^#{1,6}\s+/, '')
		.replace(/^>+\s*/, '')
		.replace(/^[-*+]\s+(\[[ xX]\]\s+)?/, '')
		.replace(/^\d+[.)]\s+/, '')
		.replace(/!\[\[([^\]]*)\]\]/g, '$1')
		.replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2')
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/[*_~`]+/g, '')
		.trim();

	return text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text;
}

// One icon for "all notes", used by the popup button and the Notes tab,
// so the two always match. Older Obsidian versions may not have the notebook icon.
let notesIcon: string | null = null;
export function notesIconId(): string {
	if (!notesIcon) {
		notesIcon = getIconIds().includes('notebook-text')
			? 'notebook-text'
			: 'book-open';
	}
	return notesIcon;
}
