// Project mutation acceptance gate.
//
// Validates Stryker's raw JSON report (`reports/mutation/mutation.json`) against the source-bound equivalence ledger
// (`mutation-equivalents.json`). Raw Stryker statuses and scores are never rewritten: equivalent survivors remain
// `Survived` and timeouts remain `Timeout` in both Stryker's report and the emitted `gate-summary.json`.
//
//   node scripts/mutation-gate.mjs
//   node scripts/mutation-gate.mjs --report reports/mutation/mutation.json --ledger mutation-equivalents.json --variant all
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { VARIANT_BARREL_FILES, VARIANT_MUTATED_FILES } from '../stryker.config.mjs'

export const DEFAULT_REPORT_PATH = 'reports/mutation/mutation.json'
export const DEFAULT_SUMMARY_PATH = 'reports/mutation/gate-summary.json'
export const DEFAULT_LEDGER_PATH = 'mutation-equivalents.json'

const STRYKER_DIRECTIVE_PATTERN = /(?:\/\/|\/\*)\s*Stryker\s+disable\b/i
const TEST_TIMEOUT_REASON_PATTERN = /^Test timed out in \d+ms\.(?:\r?\n|$)/
const VALID_VARIANTS = new Set(['all', ...Object.keys(VARIANT_MUTATED_FILES)])

export const normalizeRelPath = (filePath) => filePath.replaceAll('\\', '/').replace(/^\.\//, '')

export const isCanonicalRelPath = (filePath) =>
  typeof filePath === 'string' &&
  filePath.length > 0 &&
  !filePath.startsWith('/') &&
  !filePath.startsWith('./') &&
  !filePath.includes('\\') &&
  !filePath.includes('//') &&
  !filePath.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')

export const normalizeLf = (text) => text.replaceAll('\r\n', '\n')

export const computeSourceSha256 = (sourceText) =>
  createHash('sha256').update(normalizeLf(sourceText), 'utf8').digest('hex')

const isValidLocationShape = (location) => {
  const startLine = location?.start?.line
  const startCol = location?.start?.column
  const endLine = location?.end?.line
  const endCol = location?.end?.column
  return (
    Number.isInteger(startLine) && Number.isInteger(startCol) &&
    Number.isInteger(endLine) && Number.isInteger(endCol) &&
    startLine >= 1 && startCol >= 1 && endLine >= startLine && endCol >= 1 &&
    (endLine > startLine || endCol > startCol)
  )
}

/** Extracts the exact substring addressed by a Stryker 1-based `{ start: { line, column }, end: { line, column } }` range. */
export const extractLocationText = (sourceText, location) => {
  if (!isValidLocationShape(location)) return undefined
  const lines = normalizeLf(sourceText).split('\n')
  const { line: startLine, column: startCol } = location.start
  const { line: endLine, column: endCol } = location.end
  if (endLine > lines.length) return undefined
  if (startLine === endLine) {
    const line = lines[startLine - 1]
    if (startCol - 1 > line.length || endCol - 1 > line.length) return undefined
    return line.slice(startCol - 1, endCol - 1)
  }
  const first = lines[startLine - 1]
  const last = lines[endLine - 1]
  if (startCol - 1 > first.length || endCol - 1 > last.length) return undefined
  return [
    first.slice(startCol - 1),
    ...lines.slice(startLine, endLine - 1),
    last.slice(0, endCol - 1),
  ].join('\n')
}

export const expectedFilesForVariant = (variant) => {
  if (!VALID_VARIANTS.has(variant)) {
    throw new Error(`Unsupported CLOCK_VARIANT ${JSON.stringify(variant)}; expected one of: ${[...VALID_VARIANTS].join(', ')}`)
  }
  if (variant === 'all') {
    return Object.values(VARIANT_MUTATED_FILES).flat()
  }
  return [...VARIANT_MUTATED_FILES[variant]]
}

export const allowedFilesForVariant = (variant) => {
  const expected = expectedFilesForVariant(variant)
  const barrels = variant === 'all'
    ? Object.values(VARIANT_BARREL_FILES).flat()
    : [...VARIANT_BARREL_FILES[variant]]
  return [...expected, ...barrels]
}

const walkTsFiles = (dir, rootDir, out = []) => {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkTsFiles(full, rootDir, out)
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(normalizeRelPath(path.relative(rootDir, full)))
  }
  return out
}

const discoverDiskVariantFiles = (rootDir, variant) => {
  if (variant === 'clock') {
    const srcDir = path.join(rootDir, 'src')
    if (!fs.existsSync(srcDir)) return []
    return fs.readdirSync(srcDir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.ts'))
      .map((e) => `src/${e.name}`)
  }
  if (variant === 'deadline-clock') return walkTsFiles(path.join(rootDir, 'src', 'deadline-clock'), rootDir)
  if (variant === 'exact-clock') return walkTsFiles(path.join(rootDir, 'src', 'exact-clock'), rootDir)
  return walkTsFiles(path.join(rootDir, 'src'), rootDir)
}

export const mutantKey = (file, location, mutatorName, replacement) =>
  JSON.stringify([
    normalizeRelPath(file),
    location?.start?.line ?? null,
    location?.start?.column ?? null,
    location?.end?.line ?? null,
    location?.end?.column ?? null,
    mutatorName ?? null,
    replacement ?? null,
  ])

const isSingleTestTimeout = (mutant) =>
  Array.isArray(mutant?.killedBy) &&
  mutant.killedBy.length === 1 &&
  typeof mutant.statusReason === 'string' &&
  TEST_TIMEOUT_REASON_PATTERN.test(mutant.statusReason.trim())

const formatLoc = (loc) =>
  loc?.start && loc?.end ? `${loc.start.line}:${loc.start.column}-${loc.end.line}:${loc.end.column}` : 'unknown'

const readGitProvenance = (rootDir) => {
  try {
    const gitCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    return { gitCommit, gitDirty: status.length > 0 }
  } catch {
    return { gitCommit: null, gitDirty: null }
  }
}

const readStrykerVersion = (rootDir) => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'node_modules', '@stryker-mutator', 'core', 'package.json'), 'utf8'))
    return pkg.version ?? null
  } catch {
    return null
  }
}

const emptyGateResult = ({ variant, scopeFiles, errors, fingerprintMismatches = [], directiveViolations = [], scopeViolations = [] }) => ({
  passed: false,
  variant,
  scopeFiles,
  rawStryker: null,
  matchedEquivalents: [],
  unexpectedSurvivors: [],
  unexpectedIgnored: [],
  unexpectedIncomplete: [],
  staleEquivalents: [],
  fingerprintMismatches,
  directiveViolations,
  scopeViolations,
  errors,
})

/**
 * Validates `mutation-equivalents.json` against source files on disk (schema, canonical paths, SHA-256 fingerprints,
 * exact source slices, no duplicates/orphans/no-ops, no unlisted `src/` files, and no forbidden `Stryker disable` directives).
 */
export const validateLedger = ({
  rootDir,
  ledgerPath = DEFAULT_LEDGER_PATH,
  variant = process.env.CLOCK_VARIANT ?? 'all',
  expectedFiles,
  allowedFiles,
}) => {
  const errors = []
  const customScope = expectedFiles !== undefined
  const scopeFiles = (expectedFiles ?? expectedFilesForVariant(variant)).map(normalizeRelPath)
  const scanFiles = (allowedFiles ?? (customScope ? expectedFiles : allowedFilesForVariant(variant))).map(normalizeRelPath)
  const scopeSet = new Set(scanFiles)
  const absLedger = path.resolve(rootDir, ledgerPath)

  const diskSources = new Map()
  const diskHashes = new Map()
  const readDiskFile = (relFile) => {
    const norm = normalizeRelPath(relFile)
    if (diskSources.has(norm)) return diskSources.get(norm)
    const full = path.resolve(rootDir, norm)
    if (!fs.existsSync(full)) return undefined
    const text = normalizeLf(fs.readFileSync(full, 'utf8'))
    diskSources.set(norm, text)
    diskHashes.set(norm, computeSourceSha256(text))
    return text
  }

  const fingerprintMismatches = []
  const directiveViolations = []
  const scopeViolations = []
  const ledgerEntriesByKey = new Map()
  const scopedLedgerEntries = []

  // When running against the real repository layout (not a synthetic fixture override), verify no unlisted `src/` files exist.
  if (!customScope) {
    for (const diskFile of discoverDiskVariantFiles(rootDir, variant).sort()) {
      if (!scopeSet.has(diskFile)) {
        const msg = `Unlisted source file in ${variant} scope (add to stryker.config.mjs VARIANT_MUTATED_FILES/VARIANT_BARREL_FILES): ${diskFile}`
        scopeViolations.push(msg)
        errors.push(msg)
      }
    }
  }

  const scanDirectives = () => {
    for (const file of scanFiles) {
      const source = readDiskFile(file)
      if (source === undefined) {
        errors.push(`Scoped source file missing on disk: ${file}`)
        continue
      }
      const lines = source.split('\n')
      lines.forEach((line, idx) => {
        if (STRYKER_DIRECTIVE_PATTERN.test(line)) {
          const msg = `${file}:${idx + 1}: forbidden Stryker disable directive: ${line.trim()}`
          directiveViolations.push(msg)
          errors.push(msg)
        }
      })
    }
  }

  if (!fs.existsSync(absLedger)) {
    errors.push(`Missing equivalence ledger: ${ledgerPath}`)
    scanDirectives()
    return { valid: false, scopeFiles, scanFiles, scopeSet, errors, fingerprintMismatches, directiveViolations, scopeViolations, ledgerEntriesByKey, scopedLedgerEntries, readDiskFile, diskHashes }
  }

  let ledger
  try {
    ledger = JSON.parse(fs.readFileSync(absLedger, 'utf8'))
  } catch (error) {
    errors.push(`Invalid JSON in equivalence ledger ${ledgerPath}: ${error instanceof Error ? error.message : String(error)}`)
    scanDirectives()
    return { valid: false, scopeFiles, scanFiles, scopeSet, errors, fingerprintMismatches, directiveViolations, scopeViolations, ledgerEntriesByKey, scopedLedgerEntries, readDiskFile, diskHashes }
  }

  if (ledger?.schemaVersion !== 1 || !ledger.files || typeof ledger.files !== 'object' || Array.isArray(ledger.files) || !Array.isArray(ledger.equivalents)) {
    errors.push(`Invalid equivalence ledger schema in ${ledgerPath}: expected schemaVersion 1, files object, and equivalents array`)
    scanDirectives()
    return { valid: false, scopeFiles, scanFiles, scopeSet, errors, fingerprintMismatches, directiveViolations, scopeViolations, ledgerEntriesByKey, scopedLedgerEntries, readDiskFile, diskHashes }
  }

  const allKnownFiles = customScope ? null : new Set(allowedFilesForVariant('all').map(normalizeRelPath))
  const ledgerFileFingerprints = new Map()
  const ledgerFileRefCounts = new Map()
  for (const [rawFile, meta] of Object.entries(ledger.files)) {
    if (!isCanonicalRelPath(rawFile)) {
      errors.push(`Ledger file path must be canonical POSIX relative path: ${JSON.stringify(rawFile)}`)
      continue
    }
    const file = normalizeRelPath(rawFile)
    if (allKnownFiles && !allKnownFiles.has(file)) {
      const msg = `Ledger file is not a known mutated source file: ${file}`
      scopeViolations.push(msg)
      errors.push(msg)
      continue
    }
    if (ledgerFileFingerprints.has(file)) {
      errors.push(`Duplicate ledger.files entry after normalization: ${file}`)
      continue
    }
    const expectedHash = meta?.sha256
    if (typeof expectedHash !== 'string' || !/^[0-9a-f]{64}$/.test(expectedHash)) {
      errors.push(`Ledger file ${file} has invalid sha256 fingerprint`)
      continue
    }
    ledgerFileFingerprints.set(file, expectedHash)
    ledgerFileRefCounts.set(file, 0)
    const source = readDiskFile(file)
    if (source === undefined) {
      fingerprintMismatches.push(`${file}: file missing on disk`)
      errors.push(`Ledger source file missing on disk: ${file}`)
      continue
    }
    const actualHash = diskHashes.get(file)
    if (actualHash !== expectedHash) {
      fingerprintMismatches.push(`${file}: expected ${expectedHash}, disk has ${actualHash}`)
      errors.push(`Source fingerprint drift for ${file}: ledger has ${expectedHash.slice(0, 12)}, disk has ${actualHash.slice(0, 12)}`)
    }
  }

  for (let i = 0; i < ledger.equivalents.length; i++) {
    const entry = ledger.equivalents[i]
    if (!isCanonicalRelPath(entry?.file)) {
      errors.push(`Ledger entry #${i} file path must be canonical POSIX relative path: ${JSON.stringify(entry?.file)}`)
      continue
    }
    const file = normalizeRelPath(entry.file)
    if (!ledgerFileFingerprints.has(file)) {
      errors.push(`Ledger entry #${i} references file ${JSON.stringify(entry.file)} not listed in ledger.files`)
      continue
    }
    ledgerFileRefCounts.set(file, (ledgerFileRefCounts.get(file) ?? 0) + 1)
    if (!isValidLocationShape(entry.location)) {
      errors.push(`Ledger entry #${i} (${file}) has invalid 1-based location: ${JSON.stringify(entry.location)}`)
      continue
    }
    if (typeof entry.mutatorName !== 'string' || entry.mutatorName.length === 0) {
      errors.push(`Ledger entry #${i} (${file}) is missing mutatorName`)
      continue
    }
    if (typeof entry.original !== 'string' || entry.original.length === 0) {
      errors.push(`Ledger entry #${i} (${file}) is missing original source slice`)
      continue
    }
    if (typeof entry.replacement !== 'string' || entry.replacement.length === 0) {
      errors.push(`Ledger entry #${i} (${file}) is missing replacement`)
      continue
    }
    if (entry.original === entry.replacement) {
      errors.push(`Ledger entry #${i} (${file} ${formatLoc(entry.location)}) is a no-op (original equals replacement)`)
      continue
    }
    if (typeof entry.reason !== 'string' || entry.reason.trim().length < 10) {
      errors.push(`Ledger entry #${i} (${file}) requires a supported-contract equivalence reason`)
      continue
    }
    const diskSource = readDiskFile(file)
    if (diskSource !== undefined) {
      const actualSlice = extractLocationText(diskSource, entry.location)
      if (actualSlice !== entry.original) {
        errors.push(
          `Ledger entry #${i} (${file} ${formatLoc(entry.location)}) source mismatch: expected ${JSON.stringify(entry.original)}, disk has ${JSON.stringify(actualSlice)}`,
        )
      }
    }
    const key = mutantKey(file, entry.location, entry.mutatorName, entry.replacement)
    if (ledgerEntriesByKey.has(key)) {
      errors.push(`Duplicate ledger entry for ${file} ${formatLoc(entry.location)} (${entry.mutatorName} -> ${JSON.stringify(entry.replacement)})`)
      continue
    }
    const normalizedEntry = { ...entry, file, key }
    ledgerEntriesByKey.set(key, normalizedEntry)
    if (scopeSet.has(file)) {
      scopedLedgerEntries.push(normalizedEntry)
    }
  }

  for (const [file, count] of ledgerFileRefCounts.entries()) {
    if (count === 0) {
      errors.push(`Orphan ledger file entry with zero equivalents: ${file}`)
    }
  }

  scanDirectives()

  return {
    valid: errors.length === 0,
    scopeFiles,
    scanFiles,
    scopeSet,
    errors,
    fingerprintMismatches,
    directiveViolations,
    scopeViolations,
    ledgerEntriesByKey,
    scopedLedgerEntries,
    readDiskFile,
    diskHashes,
  }
}

/**
 * Evaluates a raw Stryker JSON report against the source-bound equivalence ledger.
 * Pure with respect to the filesystem under `rootDir` (never mutates the raw report).
 */
export const evaluateMutationGate = ({
  rootDir,
  reportPath = DEFAULT_REPORT_PATH,
  ledgerPath = DEFAULT_LEDGER_PATH,
  variant = process.env.CLOCK_VARIANT ?? 'all',
  expectedFiles,
  allowedFiles,
}) => {
  const checked = validateLedger({ rootDir, ledgerPath, variant, expectedFiles, allowedFiles })
  const { scopeFiles, scopeSet, errors, fingerprintMismatches, directiveViolations, scopeViolations, ledgerEntriesByKey, scopedLedgerEntries, readDiskFile, diskHashes } = checked

  const absReport = path.resolve(rootDir, reportPath)
  if (!fs.existsSync(absReport)) {
    errors.push(`Missing Stryker JSON report: ${reportPath}`)
    return emptyGateResult({ variant, scopeFiles, errors, fingerprintMismatches, directiveViolations, scopeViolations })
  }

  let report
  try {
    report = JSON.parse(fs.readFileSync(absReport, 'utf8'))
  } catch (error) {
    errors.push(`Invalid JSON in Stryker report ${reportPath}: ${error instanceof Error ? error.message : String(error)}`)
    return emptyGateResult({ variant, scopeFiles, errors, fingerprintMismatches, directiveViolations, scopeViolations })
  }

  if (typeof report?.schemaVersion !== 'string' || report.schemaVersion.length === 0) {
    errors.push(`Stryker report ${reportPath} is missing schemaVersion`)
  }
  if (!report?.files || typeof report.files !== 'object' || Array.isArray(report.files) || Object.keys(report.files).length === 0) {
    errors.push(`Stryker report ${reportPath} contains no file results`)
    return emptyGateResult({ variant, scopeFiles, errors, fingerprintMismatches, directiveViolations, scopeViolations })
  }

  const reportFiles = new Map()
  for (const [rawFile, fileReport] of Object.entries(report.files)) {
    const file = normalizeRelPath(rawFile)
    if (reportFiles.has(file)) {
      const msg = `Duplicate file entry in Stryker report after path normalization: ${file}`
      scopeViolations.push(msg)
      errors.push(msg)
      continue
    }
    reportFiles.set(file, fileReport)
  }

  // Verify configured scope matches reported files, every file carries source + mutants, and report source matches disk.
  const requiredSet = new Set(scopeFiles)
  for (const [file, fileReport] of reportFiles.entries()) {
    if (!scopeSet.has(file)) {
      const msg = `Unexpected out-of-scope file in Stryker report for variant ${variant}: ${file}`
      scopeViolations.push(msg)
      errors.push(msg)
    }
    if (typeof fileReport?.source !== 'string') {
      const msg = `Stryker report missing source text for ${file}`
      fingerprintMismatches.push(msg)
      errors.push(msg)
    } else {
      const diskSource = readDiskFile(file)
      if (diskSource !== undefined) {
        const reportHash = computeSourceSha256(fileReport.source)
        const diskHash = diskHashes.get(file)
        if (reportHash !== diskHash) {
          const msg = `Stale Stryker report for ${file}: report sha256 ${reportHash.slice(0, 12)} != disk ${diskHash.slice(0, 12)}`
          fingerprintMismatches.push(msg)
          errors.push(msg)
        }
      }
    }
    if (!Array.isArray(fileReport?.mutants)) {
      const msg = `Stryker report missing mutants array for ${file}`
      scopeViolations.push(msg)
      errors.push(msg)
    } else if (requiredSet.has(file) && fileReport.mutants.length === 0) {
      const msg = `Stryker report has 0 mutants for required mutated file ${file}`
      scopeViolations.push(msg)
      errors.push(msg)
    }
  }
  for (const file of scopeFiles) {
    if (!reportFiles.has(file)) {
      const msg = `Expected file missing from Stryker report for variant ${variant}: ${file}`
      scopeViolations.push(msg)
      errors.push(msg)
    }
  }

  // 4. Audit every mutant in the raw report without mutating raw statuses.
  const counts = {
    total: 0,
    killed: 0,
    timeout: 0,
    survived: 0,
    noCoverage: 0,
    ignored: 0,
    compileError: 0,
    runtimeError: 0,
    pending: 0,
    unknown: 0,
  }
  const perFile = {}
  const unexpectedSurvivors = []
  const unexpectedIgnored = []
  const unexpectedIncomplete = []
  const matchedEquivalents = []
  const matchedStatusByKey = new Map()

  const recordAllowMatch = (key, normalizedStatus, entry, mutant, rawStatus, reportSource) => {
    if (matchedStatusByKey.has(key)) {
      errors.push(`Duplicate mutant in Stryker report for allowlisted key ${entry.file} ${formatLoc(mutant.location)} [${mutant.mutatorName}]`)
      return false
    }
    const originalSlice = typeof reportSource === 'string' ? extractLocationText(reportSource, mutant.location) : undefined
    if (originalSlice !== entry.original) {
      errors.push(
        `Report source slice mismatch for allowlisted equivalent ${entry.file} ${formatLoc(mutant.location)}: ledger expects ${JSON.stringify(entry.original)}, report has ${JSON.stringify(originalSlice)}`,
      )
      matchedStatusByKey.set(key, 'Mismatch')
      return false
    }
    matchedStatusByKey.set(key, normalizedStatus)
    matchedEquivalents.push({
      file: entry.file,
      location: mutant.location,
      mutatorName: mutant.mutatorName,
      original: entry.original,
      replacement: mutant.replacement,
      rawStatus,
      reason: entry.reason,
    })
    return true
  }

  for (const [file, fileReport] of [...reportFiles.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const mutants = Array.isArray(fileReport?.mutants) ? fileReport.mutants : []
    const fileCounts = { total: 0, killed: 0, timeout: 0, survived: 0, noCoverage: 0, ignored: 0, other: 0 }
    const reportSource = typeof fileReport?.source === 'string' ? fileReport.source : undefined

    for (const mutant of mutants) {
      counts.total++
      fileCounts.total++
      const status = mutant?.status
      const key = mutantKey(file, mutant.location, mutant.mutatorName, mutant.replacement)
      const allow = ledgerEntriesByKey.get(key)
      switch (status) {
        case 'Killed':
          counts.killed++
          fileCounts.killed++
          if (allow) {
            if (isSingleTestTimeout(mutant)) {
              recordAllowMatch(key, 'Timeout', allow, mutant, 'Killed (test timeout)', reportSource)
            } else if (matchedStatusByKey.has(key)) {
              errors.push(`Duplicate mutant in Stryker report for allowlisted key ${file} ${formatLoc(mutant.location)} [${mutant.mutatorName}]`)
            } else {
              matchedStatusByKey.set(key, 'Killed')
            }
          }
          break
        case 'Timeout': {
          counts.timeout++
          fileCounts.timeout++
          if (allow) {
            recordAllowMatch(key, 'Timeout', allow, mutant, 'Timeout', reportSource)
          }
          break
        }
        case 'Survived': {
          counts.survived++
          fileCounts.survived++
          const originalSlice = typeof reportSource === 'string' ? extractLocationText(reportSource, mutant.location) : undefined
          if (allow) {
            if (!recordAllowMatch(key, 'Survived', allow, mutant, 'Survived', reportSource)) {
              const desc = `${file} ${formatLoc(mutant.location)} [${mutant.mutatorName}] ${JSON.stringify(originalSlice)} -> ${JSON.stringify(mutant.replacement)}`
              unexpectedSurvivors.push(desc)
            }
          } else {
            const desc = `${file} ${formatLoc(mutant.location)} [${mutant.mutatorName}] ${JSON.stringify(originalSlice)} -> ${JSON.stringify(mutant.replacement)}`
            unexpectedSurvivors.push(desc)
            errors.push(`Unknown survivor: ${desc}`)
          }
          break
        }
        case 'Ignored': {
          counts.ignored++
          fileCounts.ignored++
          if (allow && !matchedStatusByKey.has(key)) matchedStatusByKey.set(key, 'Ignored')
          const desc = `${file} ${formatLoc(mutant.location)} [${mutant.mutatorName}] -> ${JSON.stringify(mutant.replacement)} (${mutant.statusReason ?? 'ignored'})`
          unexpectedIgnored.push(desc)
          errors.push(`Unexpected ignored mutant: ${desc}`)
          break
        }
        case 'NoCoverage': {
          counts.noCoverage++
          fileCounts.noCoverage++
          if (allow && !matchedStatusByKey.has(key)) matchedStatusByKey.set(key, 'NoCoverage')
          const desc = `${file} ${formatLoc(mutant.location)} [${mutant.mutatorName}] -> ${JSON.stringify(mutant.replacement)}`
          unexpectedIncomplete.push(`NoCoverage: ${desc}`)
          errors.push(`Uncovered mutant (NoCoverage): ${desc}`)
          break
        }
        case 'CompileError':
        case 'RuntimeError':
        case 'Pending': {
          if (status === 'CompileError') counts.compileError++
          else if (status === 'RuntimeError') counts.runtimeError++
          else counts.pending++
          fileCounts.other++
          if (allow && !matchedStatusByKey.has(key)) matchedStatusByKey.set(key, status)
          const desc = `${status}: ${file} ${formatLoc(mutant.location)} [${mutant.mutatorName}] -> ${JSON.stringify(mutant.replacement)}`
          unexpectedIncomplete.push(desc)
          errors.push(`Incomplete/errored mutant: ${desc}`)
          break
        }
        default: {
          counts.unknown++
          fileCounts.other++
          if (allow && !matchedStatusByKey.has(key)) matchedStatusByKey.set(key, 'Unknown')
          const desc = `Unknown status ${JSON.stringify(status)}: ${file} ${formatLoc(mutant.location)}`
          unexpectedIncomplete.push(desc)
          errors.push(desc)
        }
      }
    }
    perFile[file] = fileCounts
  }

  // 5. Reject exclusion drift: every scoped ledger entry must match an existing Survived or Timeout mutant in this run.
  // An equivalent mutant cannot be Killed by a deterministic assertion test; Timeout (including a single-test Vitest
  // timeout) is permitted because slow proof suites can hit timeouts without implying a behavioral difference.
  // Non-detected invalid statuses (Ignored, NoCoverage, errors) already failed in step 4 and are not mislabeled as missing.
  const staleEquivalents = []
  for (const entry of scopedLedgerEntries) {
    const observed = matchedStatusByKey.get(entry.key)
    if (observed === undefined || observed === 'Killed') {
      const why = observed === 'Killed' ? 'was killed by tests (not equivalent)' : 'not found in Stryker report'
      const desc = `${entry.file} ${formatLoc(entry.location)} [${entry.mutatorName}] ${JSON.stringify(entry.original)} -> ${JSON.stringify(entry.replacement)} (${why})`
      staleEquivalents.push(desc)
      errors.push(`Exclusion drift: ${desc}`)
    }
  }

  const detected = counts.killed + counts.timeout
  const undetected = counts.survived + counts.noCoverage
  const scoredTotal = detected + undetected
  const mutationScorePercent = scoredTotal === 0 ? 100 : Number(((detected / scoredTotal) * 100).toFixed(2))

  const rawStryker = {
    schemaVersion: report.schemaVersion ?? null,
    ...counts,
    detected,
    undetected,
    scoredTotal,
    mutationScorePercent,
    perFile,
  }

  return {
    passed: errors.length === 0,
    variant,
    scopeFiles,
    rawStryker,
    matchedEquivalents,
    unexpectedSurvivors,
    unexpectedIgnored,
    unexpectedIncomplete,
    staleEquivalents,
    fingerprintMismatches,
    directiveViolations,
    scopeViolations,
    errors,
  }
}

export const parseArgs = (argv) => {
  const opts = {
    reportPath: DEFAULT_REPORT_PATH,
    ledgerPath: DEFAULT_LEDGER_PATH,
    summaryPath: DEFAULT_SUMMARY_PATH,
    variant: process.env.CLOCK_VARIANT ?? 'all',
    rootDir: path.resolve(import.meta.dirname, '..'),
  }
  const valueFlags = new Set(['--report', '--ledger', '--summary', '--variant', '--root'])
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!valueFlags.has(arg)) throw new Error(`Unknown argument: ${arg}`)
    const next = argv[i + 1]
    if (next === undefined || next === '' || next.startsWith('--')) {
      throw new Error(`Missing value for ${arg}`)
    }
    i++
    if (arg === '--report') opts.reportPath = next
    else if (arg === '--ledger') opts.ledgerPath = next
    else if (arg === '--summary') opts.summaryPath = next
    else if (arg === '--variant') opts.variant = next
    else if (arg === '--root') opts.rootDir = path.resolve(next)
  }
  expectedFilesForVariant(opts.variant)
  return opts
}

const main = () => {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(`Mutation gate CLI error: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
  const result = evaluateMutationGate(opts)
  const provenance = {
    ...readGitProvenance(opts.rootDir),
    nodeVersion: process.version,
    strykerVersion: readStrykerVersion(opts.rootDir),
    generatedAt: new Date().toISOString(),
  }

  const summary = {
    schemaVersion: 1,
    provenance,
    scope: {
      variant: result.variant,
      files: result.scopeFiles,
      reportPath: opts.reportPath,
      ledgerPath: opts.ledgerPath,
    },
    rawStryker: result.rawStryker,
    projectGate: {
      passed: result.passed,
      allowlistedEquivalentsMatched: result.matchedEquivalents.length,
      matchedEquivalents: result.matchedEquivalents,
      unexpectedSurvivors: result.unexpectedSurvivors,
      unexpectedIgnored: result.unexpectedIgnored,
      unexpectedIncomplete: result.unexpectedIncomplete,
      staleEquivalents: result.staleEquivalents,
      fingerprintMismatches: result.fingerprintMismatches,
      directiveViolations: result.directiveViolations,
      scopeViolations: result.scopeViolations,
      errors: result.errors,
    },
  }

  const absSummary = path.resolve(opts.rootDir, opts.summaryPath)
  fs.mkdirSync(path.dirname(absSummary), { recursive: true })
  fs.writeFileSync(absSummary, `${JSON.stringify(summary, null, 2)}\n`, 'utf8')

  if (result.rawStryker) {
    const r = result.rawStryker
    const matchedSurvived = result.matchedEquivalents.filter((m) => m.rawStatus === 'Survived').length
    const matchedTimeout = result.matchedEquivalents.filter((m) => m.rawStatus !== 'Survived').length
    console.log(
      `Mutation gate (${result.variant}): raw Stryker score ${r.mutationScorePercent.toFixed(2)}% ` +
      `(killed=${r.killed}, timeout=${r.timeout}, survived=${r.survived}, ignored=${r.ignored}, noCoverage=${r.noCoverage}, total=${r.total}); ` +
      `allowlisted equivalents verified=${result.matchedEquivalents.length} (survived=${matchedSurvived}, timeout=${matchedTimeout})`,
    )
  }

  if (!result.passed) {
    console.error(`Mutation gate FAILED (${result.errors.length} issue${result.errors.length === 1 ? '' : 's'}):`)
    for (const err of result.errors) console.error(`  - ${err}`)
    process.exit(1)
  }
  console.log(`Mutation gate PASSED: 0 unknown survivors, 0 ignored mutants, ${result.matchedEquivalents.length} source-bound equivalent(s) verified.`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
