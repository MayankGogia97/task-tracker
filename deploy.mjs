import {
	copyFileSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
	watch,
} from 'fs';
import { join } from 'path';

// Fill in your real vault paths (forward slashes, even on Windows)
const VAULTS = {
	test: 'Test-Path',
	main: 'Main-Path',
};

const target = process.argv[2];
const watchMode = process.argv.includes('--watch');

if (!VAULTS[target]) {
	console.error(
		`Usage: node deploy.mjs <${Object.keys(VAULTS).join('|')}> [--watch]`,
	);
	process.exit(1);
}

// Folder name always matches the id in manifest.json
const id = JSON.parse(readFileSync('manifest.json', 'utf8')).id;
const dir = join(VAULTS[target], '.obsidian', 'plugins', id);

function copyAll() {
	mkdirSync(dir, { recursive: true });
	for (const file of ['main.js', 'manifest.json', 'styles.css']) {
		copyFileSync(file, join(dir, file));
	}
	// Lets the "Hot Reload" plugin auto-reload (test vault only)
	if (target === 'test') writeFileSync(join(dir, '.hotreload'), '');
	console.log(new Date().toLocaleTimeString(), 'Copied to', dir);
}

copyAll();

if (watchMode) {
	let timer;
	for (const file of ['main.js', 'styles.css', 'manifest.json']) {
		watch(file, () => {
			clearTimeout(timer);
			timer = setTimeout(copyAll, 200);
		});
	}
	console.log('Watching for changes. Press Ctrl+C to stop.');
}
