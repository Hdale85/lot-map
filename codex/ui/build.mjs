// Bundle a Lot Map panel entry into one offline MCP Apps HTML resource.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const repo = fileURLToPath(new URL('../../', import.meta.url))

export async function buildPanelHtml(entryPath) {
  const [css, license] = await Promise.all([
    readFile(new URL('panel.css', import.meta.url), 'utf8'),
    readFile(new URL('../../LICENSE', import.meta.url), 'utf8'),
  ])
  const { outputFiles: [script] } = await build({
    absWorkingDir: repo,
    entryPoints: [resolve(entryPath)],
    bundle: true,
    format: 'iife',
    target: 'es2022',
    charset: 'utf8',
    write: false,
  })
  return `<!doctype html>
<!--
${license.trim()}
-->
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Lot Map</title>
<style>${css}</style>
</head>
<body>
<main id="lot-map"></main>
<script>${script.text.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>
`
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [entry, output] = process.argv.slice(2)
  if (!entry || !output) {
    console.error('Usage: node codex/ui/build.mjs <entry> <output.html>')
    process.exitCode = 2
  } else {
    const html = await buildPanelHtml(entry)
    await mkdir(dirname(resolve(output)), { recursive: true })
    await writeFile(output, html)
  }
}
