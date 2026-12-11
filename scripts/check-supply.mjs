// Supply-chain checks, run in CI and before every publish (docs/security.md, "The npm supply chain").
//
// 1. Every installed package comes from the npm registry with an integrity hash: nothing from git, a tarball URL or
//    another registry can slip into package-lock.json.
// 2. Each published package holds only what it should: its build, its source, the licence, the readme and
//    package.json (and the panel's stylesheet). No tests, fixtures, .env files or anything else that happens to sit in
//    the folder.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const problems = []

const lock = JSON.parse(readFileSync(`${root}package-lock.json`, 'utf8'))
for (const [path, entry] of Object.entries(lock.packages ?? {})) {
  if (!path.includes('node_modules/') || entry.link) continue   // the workspace's own folders
  if (!entry.resolved?.startsWith('https://registry.npmjs.org/')) problems.push(`${path} comes from ${entry.resolved ?? 'nowhere'}, not the npm registry`)
  else if (!entry.integrity?.startsWith('sha512-')) problems.push(`${path} has no sha512 integrity hash`)
}

const allowed = {
  '@teovo/server': ['dist/', 'src/'],
  '@teovo/react': ['dist/', 'src/', 'styles.css'],
  '@teovo/db': ['dist/', 'src/'],
  '@teovo/cloud': ['dist/', 'src/'],
  teovo: ['dist/', 'src/'],
}
const always = ['package.json', 'README.md', 'LICENSE']
const never = [/\.test\.tsx?$/, /(^|\/)\.env/, /(^|\/)fixtures\//, /(^|\/)trials\//, /\.log$/]

for (const dir of ['server', 'react', 'db', 'cloud', 'cli']) {
  const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: `${root}packages/${dir}`, encoding: 'utf8' })
  const [pack] = JSON.parse(out)
  const ok = allowed[pack.name]
  if (!ok) { problems.push(`packages/${dir} is ${pack.name}, which this check doesn't know`); continue }
  for (const { path } of pack.files) {
    const fine = (always.includes(path) || ok.some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p))) && !never.some((re) => re.test(path))
    if (!fine) problems.push(`${pack.name} would publish ${path}`)
  }
}

if (problems.length) {
  console.error(`Supply-chain check failed:\n- ${problems.join('\n- ')}`)
  process.exit(1)
}
console.log('Supply-chain check passed: every dependency is from the npm registry with a hash, and each package holds only its own files.')
