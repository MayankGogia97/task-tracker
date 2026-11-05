import { App, Scope } from 'obsidian';

// Makes Ctrl/Cmd+Enter work inside a text box. Obsidian has its own Ctrl+Enter hotkey,
// so a plain key listener on the box can lose to it. While the box is focused, our own
// Scope sits in front of Obsidian's and handles the key itself.
// Returns a function that releases the scope (safe to call more than once).
export function bindSaveShortcut(
	app: App,
	el: HTMLElement,
	onSave: () => void,
): () => void {
	const scope = new Scope(app.scope);
	scope.register(['Mod'], 'Enter', () => {
		onSave();
		return false; // handled: stops Obsidian's own hotkey and the browser default
	});

	let active = false;
	const push = () => {
		if (active) return;
		active = true;
		app.keymap.pushScope(scope);
	};
	const pop = () => {
		if (!active) return;
		active = false;
		app.keymap.popScope(scope);
	};

	el.addEventListener('focus', push);
	el.addEventListener('blur', pop);
	if (document.activeElement === el) push();
	return pop;
}
