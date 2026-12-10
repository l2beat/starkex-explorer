// Compiles the mock StarkEx contracts with the solc version bundled in the
// pinned `solc` npm package, so the build never downloads a compiler.
const fs = require('fs')
const path = require('path')
const solc = require('solc')
const { runTypeChain, glob } = require('typechain')

const CONTRACTS_DIR = __dirname
const BUILD_DIR = path.join(__dirname, '..', 'build')

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

async function main() {
  const output = compile(readSources())
  fs.mkdirSync(BUILD_DIR, { recursive: true })
  const artifactPaths = writeArtifacts(output)
  await runTypeChain({
    cwd: process.cwd(),
    filesToProcess: artifactPaths,
    allFiles: glob(process.cwd(), artifactPaths),
    outDir: path.join(BUILD_DIR, 'typechain'),
    target: 'ethers-v5',
  })
}

function readSources() {
  const sources = {}
  for (const file of fs.readdirSync(CONTRACTS_DIR)) {
    if (file.endsWith('.sol')) {
      const content = fs.readFileSync(path.join(CONTRACTS_DIR, file), 'utf8')
      sources[file] = { content }
    }
  }
  return sources
}

function compile(sources) {
  const input = {
    language: 'Solidity',
    sources,
    settings: {
      outputSelection: {
        '*': { '*': ['abi', 'evm.bytecode', 'evm.deployedBytecode'] },
      },
    },
  }
  const output = JSON.parse(solc.compile(JSON.stringify(input)))
  const errors = (output.errors ?? []).filter((e) => e.severity === 'error')
  if (errors.length > 0) {
    throw new Error(errors.map((e) => e.formattedMessage).join('\n'))
  }
  return output
}

function writeArtifacts(output) {
  const artifactPaths = []
  for (const contracts of Object.values(output.contracts)) {
    for (const [name, contract] of Object.entries(contracts)) {
      const artifactPath = path.join(BUILD_DIR, `${name}.json`)
      const artifact = {
        abi: contract.abi,
        evm: contract.evm,
        bytecode: contract.evm.bytecode.object,
      }
      fs.writeFileSync(artifactPath, JSON.stringify(artifact, null, 2))
      artifactPaths.push(artifactPath)
    }
  }
  return artifactPaths
}
