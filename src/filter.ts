import { setIcon } from 'obsidian';
import type TaskTrackerPlugin from './main';

export interface FilterState {
	open: boolean;
}

export function drawTaskFilter(
	plugin: TaskTrackerPlugin,
	root: HTMLElement,
	state: FilterState,
	rerender: () => void,
) {
	const tasks = plugin.settings.tasks;
	if (tasks.length < 2) return; // nothing to filter with 0 or 1 tasks

	const visible = plugin.visibleTasks();
	const label =
		visible.length === tasks.length
			? 'All tasks'
			: visible.length === 1
				? (visible[0]?.name ?? '')
				: `${visible.length} of ${tasks.length} tasks`;

	const wrap = root.createDiv({ cls: 'tt-filter' });
	const btn = wrap.createEl('button', { cls: 'tt-filter-btn' });
	btn.createSpan({ text: label });
	const chev = btn.createSpan({ cls: 'tt-filter-chev' });
	setIcon(chev, state.open ? 'chevron-up' : 'chevron-down');
	btn.onclick = () => {
		state.open = !state.open;
		rerender();
	};

	if (!state.open) return;

	const list = wrap.createDiv({ cls: 'tt-filter-list' });

	if (visible.length < tasks.length) {
		const all = list.createEl('button', {
			text: 'Select all',
			cls: 'tt-link tt-select-all',
		});
		all.onclick = async () => {
			await plugin.selectAllTasks();
			rerender();
		};
	}

	for (const task of tasks) {
		const isOn = visible.some((t) => t.id === task.id);
		const row = list.createEl('label', { cls: 'tt-filter-item' });
		const box = row.createEl('input', { type: 'checkbox' });
		box.checked = isOn;
		box.disabled = isOn && visible.length === 1; // can't uncheck the last one
		const dot = row.createSpan({ cls: 'tt-dot' });
		dot.style.backgroundColor = task.color;
		row.createSpan({ text: task.name });

		box.onchange = async () => {
			await plugin.toggleTaskFilter(task.id);
			rerender();
		};
	}
}
