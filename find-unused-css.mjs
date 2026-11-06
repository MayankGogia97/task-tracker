import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

// Lists CSS classes in styles.css that no file in src/ mentions. Read-only.
const css = readFileSync('styles.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const defined = new Set(
	[...css.matchAll(/\.(tt-[A-Za-z0-9_-]+)/g)].map((m) => m[1]),
);

const used = new Set();
const walk = (dir) => {
	for (const f of readdirSync(dir, { withFileTypes: true })) {
		const p = join(dir, f.name);
		if (f.isDirectory()) walk(p);
		else if (f.name.endsWith('.ts')) {
			for (const m of readFileSync(p, 'utf8').matchAll(
				/tt-[A-Za-z0-9_-]+/g,
			))
				used.add(m[0]);
		}
	}
};
walk('src');

// Classes built from a template string, like `tt-size-${...}`, can't be seen by this scan
const dynamic = ['tt-size-'];
const unused = [...defined].filter(
	(c) => !used.has(c) && !dynamic.some((d) => c.startsWith(d)),
);

console.log(
	unused.length
		? 'Not mentioned in src/:\n' + unused.sort().join('\n')
		: 'Nothing unused.',
);
