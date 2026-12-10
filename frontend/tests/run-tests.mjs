// 用 esbuild 把测试（含 @/ 路径别名与 Vue 组件依赖）打成单文件后在 Node 里执行。
// 测试自带 localStorage/window mock，不依赖浏览器。
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { readFileSync, rmSync } from 'node:fs'

const root = path.dirname(fileURLToPath(import.meta.url))
const srcDir = path.resolve(root, '..', 'src')
const entry = path.resolve(root, 'batch-rollback.test.ts')
const outfile = path.resolve(root, '.tmp-batch-test.mjs')

// .vue 单文件组件在这些测试里不直接挂载，提供一个最小空模块兜底。
const vueStubPlugin = {
  name: 'vue-stub',
  setup(pluginBuild) {
    pluginBuild.onLoad({ filter: /\.vue$/ }, () => ({
      contents: 'export default {}',
      loader: 'js',
    }))
  },
}

await build({
  entryPoints: [entry],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile,
  alias: { '@': srcDir },
  plugins: [vueStubPlugin],
  logLevel: 'warning',
})

const code = readFileSync(outfile, 'utf8')
try {
  await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
} finally {
  rmSync(outfile, { force: true })
}
