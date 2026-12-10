const esbuild = require('esbuild')
const path = require('path')

module.exports = { bundleScripts }

function bundleScripts() {
  return esbuild.build({
    entryPoints: [path.join(__dirname, '../src/scripts/index.ts')],
    outfile: path.join(__dirname, '../build/static/scripts/main.js'),
    bundle: true,
    minify: true,
    logLevel: 'info',
    plugins: [singleZodWithoutExtraLocales()],
  })
}

// Zod ships CJS and ESM builds. Our own code imports the ESM build while the
// compiled workspace packages (e.g. @explorer/shared) require the CJS one, so
// without this the bundle contains two separate zod instances. Its `locales`
// namespace (~265kB minified) is also unused: English is registered directly.
function singleZodWithoutExtraLocales() {
  const zodDir = path.dirname(require.resolve('zod/package.json'))
  const zodEsmEntry = path.join(zodDir, 'index.js')
  const localesIndex = path.join(zodDir, 'v4', 'locales', 'index.js')
  const englishLocale = path.join(zodDir, 'v4', 'locales', 'en.js')

  return {
    name: 'single-zod-without-extra-locales',
    setup(build) {
      build.onResolve({ filter: /^zod$/ }, () => ({ path: zodEsmEntry }))
      build.onLoad({ filter: /[\\/]locales[\\/]index\.js$/ }, (args) => {
        if (args.path !== localesIndex) {
          return undefined
        }
        return {
          contents: `export { default as en } from ${JSON.stringify(
            englishLocale
          )}`,
          loader: 'js',
        }
      })
    },
  }
}
