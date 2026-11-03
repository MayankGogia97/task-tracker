import { Notice } from 'obsidian';

export interface TipLine {
	text: string;
	head?: boolean;
}

// Themed hover tooltip (desktop) and press-and-hold notice (touch)
export class Tooltips {
	private tip: HTMLElement | null = null;
	private timer: number | null = null;

	attach(el: HTMLElement, lines: TipLine[]) {
		el.addClass('tt-has-hint');

		let press: number | null = null;
		let touched = false;
		const cancelPress = () => {
			if (press !== null) {
				window.clearTimeout(press);
				press = null;
			}
		};

		el.addEventListener('pointerenter', (e: PointerEvent) => {
			if (e.pointerType !== 'mouse') return;
			this.hide();
			this.timer = window.setTimeout(() => this.show(el, lines), 250);
		});
		el.addEventListener('pointerleave', () => {
			cancelPress();
			this.hide();
		});
		el.addEventListener('pointerdown', (e: PointerEvent) => {
			touched = e.pointerType !== 'mouse';
			if (!touched) {
				this.hide();
				return;
			}
			cancelPress();
			press = window.setTimeout(() => {
				press = null;
				this.notice(lines);
			}, 500);
		});
		el.addEventListener('pointerup', cancelPress);
		el.addEventListener('pointercancel', cancelPress); // scrolling cancels the press
		el.addEventListener('contextmenu', (e) => {
			if (touched) e.preventDefault(); // Android long-press menu
		});
	}

	private notice(lines: TipLine[]) {
		const frag = document.createDocumentFragment();
		for (const l of lines) {
			const d = createDiv({ text: l.text });
			if (l.head) d.addClass('tt-tooltip-head');
			frag.appendChild(d);
		}
		new Notice(frag, 8000);
	}

	private show(el: HTMLElement, lines: TipLine[]) {
		this.hide();
		const tip = document.body.createDiv({ cls: 'tt-tooltip' });
		for (const l of lines) {
			tip.createDiv({
				text: l.text,
				cls: l.head ? 'tt-tooltip-head' : 'tt-tooltip-line',
			});
		}

		// Under the element, or above it if there's no room; kept inside the window
		const r = el.getBoundingClientRect();
		const w = tip.offsetWidth;
		const h = tip.offsetHeight;
		let top = r.bottom + 6;
		if (top + h > window.innerHeight - 8) top = r.top - h - 6;
		const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
		tip.style.left = `${left}px`;
		tip.style.top = `${Math.max(8, top)}px`;
		this.tip = tip;
	}

	hide() {
		if (this.timer !== null) {
			window.clearTimeout(this.timer);
			this.timer = null;
		}
		this.tip?.remove();
		this.tip = null;
	}
}
