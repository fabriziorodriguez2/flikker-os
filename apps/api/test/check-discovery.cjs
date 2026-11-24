// ¿Jest ve TODOS los archivos de test? Compara lo que lista Jest con lo que
// está versionado y en disco. Sale con 1 (y los nombres) si falta alguno.
// Uso: npm run test:discovery --workspace=apps/api
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const norm = (f) => path.relative(root, f).split(path.sep).join('/');
const walk = (d) =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const jest = new Set(
  execFileSync(process.execPath, [require.resolve('jest/bin/jest'), '--listTests'], { cwd: root, encoding: 'utf8' })
    .split(/\r?\n/).filter(Boolean).map(norm),
);
const disk = walk(path.join(root, 'src')).filter((f) => f.endsWith('.spec.ts')).map(norm);
const git = execFileSync('git', ['ls-files', '--', 'src'], { cwd: root, encoding: 'utf8' }).split('\n').filter((f) => f.endsWith('.spec.ts'));
const missing = [...new Set([...disk, ...git])].filter((f) => !jest.has(f));
console.log(`jest ${jest.size} · disco ${disk.length} · git ${git.length} · sin detectar ${missing.length}`);
for (const f of missing) console.log(`  ${f} (${fs.existsSync(path.join(root, f)) ? 'en disco' : 'NO está en disco'})`);
process.exit(missing.length ? 1 : 0);
