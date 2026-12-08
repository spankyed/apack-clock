import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { computeSourceSha256, evaluateMutationGate, extractLocationText, isCanonicalRelPath, parseArgs, validateLedger } from './mutation-gate.mjs'

const REPO_ROOT = path.resolve(import.meta.dirname, '..')

const makeFixture = ({ source, mutants, equivalents, extraFiles = {}, reportFileOverrides, ledgerOverride, reportSchemaVersion = '1' }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apack-mutation-gate-'))
  const fileRel = 'src/sample.ts'
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(dir, fileRel), source, 'utf8')
  for (const [rel, content] of Object.entries(extraFiles)) {
    const abs = path.join(dir, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content, 'utf8')
  }

  const ledger = ledgerOverride ?? {
    schemaVersion: 1,
    files: { [fileRel]: { sha256: computeSourceSha256(source) } },
    equivalents,
  }
  fs.writeFileSync(path.join(dir, 'mutation-equivalents.json'), JSON.stringify(ledger, null, 2), 'utf8')

  const report = {
    ...(reportSchemaVersion !== undefined ? { schemaVersion: reportSchemaVersion } : {}),
    files: reportFileOverrides ?? {
      [fileRel]: {
        language: 'ts',
        source,
        mutants,
      },
    },
  }
  fs.mkdirSync(path.join(dir, 'reports', 'mutation'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'reports', 'mutation', 'mutation.json'), JSON.stringify(report, null, 2), 'utf8')
  return { dir, fileRel, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

const SAMPLE_SOURCE = 'export const max = (a: number, b: number): number => (a > b ? a : b)\n'
const EQ_LOC = { start: { line: 1, column: 55 }, end: { line: 1, column: 60 } }
const SAMPLE_EQ = {
  file: 'src/sample.ts',
  location: EQ_LOC,
  mutatorName: 'EqualityOperator',
  original: 'a > b',
  replacement: 'a >= b',
  reason: 'Equal arguments return the identical value on either ternary branch.',
}

describe('scripts/mutation-gate.mjs', () => {
  it('extracts exact 1-based Stryker source slices across single and multi-line ranges', () => {
    assert.equal(extractLocationText(SAMPLE_SOURCE, EQ_LOC), 'a > b')
    const multi = 'line1\n  foo(\n    bar)\n'
    assert.equal(
      extractLocationText(multi, { start: { line: 2, column: 3 }, end: { line: 3, column: 9 } }),
      'foo(\n    bar)',
    )
    assert.equal(extractLocationText(SAMPLE_SOURCE, { start: { line: 1, column: 5 }, end: { line: 1, column: 5 } }), undefined)
  })

  it('passes when every survivor matches an exact source-bound equivalent and preserves raw counts/score', () => {
    const fx = makeFixture({
      source: SAMPLE_SOURCE,
      equivalents: [SAMPLE_EQ],
      mutants: [
        { id: '1', mutatorName: 'EqualityOperator', replacement: 'a >= b', location: EQ_LOC, status: 'Survived' },
        { id: '2', mutatorName: 'EqualityOperator', replacement: 'a <= b', location: EQ_LOC, status: 'Killed', killedBy: ['t1'] },
        { id: '3', mutatorName: 'ConditionalExpression', replacement: 'true', location: EQ_LOC, status: 'Timeout' },
      ],
    })
    try {
      const res = evaluateMutationGate({ rootDir: fx.dir, expectedFiles: ['src/sample.ts'], variant: 'clock' })
      assert.equal(res.passed, true, res.errors.join('\n'))
      assert.equal(res.matchedEquivalents.length, 1)
      // Raw Stryker counts and score remain untouched: 1 Survived, 1 Killed, 1 Timeout -> 2/3 = 66.67%
      assert.equal(res.rawStryker.killed, 1)
      assert.equal(res.rawStryker.timeout, 1)
      assert.equal(res.rawStryker.survived, 1)
      assert.equal(res.rawStryker.ignored, 0)
      assert.equal(res.rawStryker.mutationScorePercent, 66.67)
    } finally {
      fx.cleanup()
    }
  })

  it('rejects a behavior-changing replacement at the same location/mutator as an allowlisted equivalent', () => {
    const fx = makeFixture({
      source: SAMPLE_SOURCE,
      equivalents: [SAMPLE_EQ],
      mutants: [
        { id: '1', mutatorName: 'EqualityOperator', replacement: 'a >= b', location: EQ_LOC, status: 'Survived' },
        { id: '2', mutatorName: 'EqualityOperator', replacement: 'a <= b', location: EQ_LOC, status: 'Survived' },
      ],
    })
    try {
      const res = evaluateMutationGate({ rootDir: fx.dir, expectedFiles: ['src/sample.ts'], variant: 'clock' })
      assert.equal(res.passed, false)
      assert.equal(res.unexpectedSurvivors.length, 1)
      assert.match(res.unexpectedSurvivors[0], /a <= b/)
    } finally {
      fx.cleanup()
    }
  })

  it('rejects unexpected Ignored mutants and forbidden Stryker disable directives', () => {
    const commented = '// Stryker disable next-line EqualityOperator\n' + SAMPLE_SOURCE
    const loc = { start: { line: 2, column: 55 }, end: { line: 2, column: 60 } }
    const fx = makeFixture({
      source: commented,
      equivalents: [{ ...SAMPLE_EQ, location: loc }],
      mutants: [
        { id: '1', mutatorName: 'EqualityOperator', replacement: 'a >= b', location: loc, status: 'Ignored', statusReason: 'Ignored by comment' },
      ],
    })
    try {
      const res = evaluateMutationGate({ rootDir: fx.dir, expectedFiles: ['src/sample.ts'], variant: 'clock' })
      assert.equal(res.passed, false)
      assert.equal(res.directiveViolations.length, 1)
      assert.equal(res.unexpectedIgnored.length, 1)
      // Ignored allowlisted mutant is already reported as unexpectedIgnored and must not emit a misleading "not found" drift error.
      assert.equal(res.staleEquivalents.length, 0)
    } finally {
      fx.cleanup()
    }
  })

  it('rejects genuine assertion kills (including spoofed or multi-test messages) while allowing strict single-test Vitest timeouts', () => {
    const fx = makeFixture({
      source: SAMPLE_SOURCE,
      equivalents: [SAMPLE_EQ],
      mutants: [
        { id: '1', mutatorName: 'EqualityOperator', replacement: 'a >= b', location: EQ_LOC, status: 'Killed', killedBy: ['t1'], statusReason: 'expected 1 to equal 2' },
      ],
    })
    try {
      const killed = evaluateMutationGate({ rootDir: fx.dir, expectedFiles: ['src/sample.ts'], variant: 'clock' })
      assert.equal(killed.passed, false)
      assert.equal(killed.staleEquivalents.length, 1)
      assert.match(killed.staleEquivalents[0], /was killed/)

      const writeReport = (mutants) => fs.writeFileSync(
        path.join(fx.dir, 'reports/mutation/mutation.json'),
        JSON.stringify({ schemaVersion: '1', files: { 'src/sample.ts': { language: 'ts', source: SAMPLE_SOURCE, mutants } } }, null, 2),
        'utf8',
      )

      // Unanchored mention of "Test timed out in ...ms" inside an assertion message MUST still be rejected as Killed.
      writeReport([{ id: '1', mutatorName: 'EqualityOperator', replacement: 'a >= b', location: EQ_LOC, status: 'Killed', killedBy: ['t1'], statusReason: 'AssertionError: expected "Test timed out in 50ms" to be empty' }])
      const spoofed = evaluateMutationGate({ rootDir: fx.dir, expectedFiles: ['src/sample.ts'], variant: 'clock' })
      assert.equal(spoofed.passed, false)
      assert.equal(spoofed.staleEquivalents.length, 1)

      // Multi-test killedBy (> 1 test) MUST still be rejected even if the first message was a timeout.
      writeReport([{ id: '1', mutatorName: 'EqualityOperator', replacement: 'a >= b', location: EQ_LOC, status: 'Killed', killedBy: ['t1', 't2'], statusReason: 'Test timed out in 60000ms.' }])
      const multiKill = evaluateMutationGate({ rootDir: fx.dir, expectedFiles: ['src/sample.ts'], variant: 'clock' })
      assert.equal(multiKill.passed, false)
      assert.equal(multiKill.staleEquivalents.length, 1)

      // Stryker Timeout on an allowlisted equivalent is accepted and stays Timeout in rawStryker.
      writeReport([{ id: '1', mutatorName: 'EqualityOperator', replacement: 'a >= b', location: EQ_LOC, status: 'Timeout' }])
      const timedOut = evaluateMutationGate({ rootDir: fx.dir, expectedFiles: ['src/sample.ts'], variant: 'clock' })
      assert.equal(timedOut.passed, true, timedOut.errors.join('\n'))
      assert.equal(timedOut.rawStryker.timeout, 1)
      assert.equal(timedOut.matchedEquivalents[0].rawStatus, 'Timeout')

      // Strict single-test Vitest timeout ("Test timed out in 60000ms.") is accepted and keeps rawStryker.killed untouched.
      writeReport([{
        id: '1',
        mutatorName: 'EqualityOperator',
        replacement: 'a >= b',
        location: EQ_LOC,
        status: 'Killed',
        killedBy: ['284'],
        statusReason: 'Test timed out in 60000ms.\nIf this is a long-running test, pass a timeout value.',
      }])
      const vitestTimedOut = evaluateMutationGate({ rootDir: fx.dir, expectedFiles: ['src/sample.ts'], variant: 'clock' })
      assert.equal(vitestTimedOut.passed, true, vitestTimedOut.errors.join('\n'))
      assert.equal(vitestTimedOut.rawStryker.killed, 1)
      assert.equal(vitestTimedOut.matchedEquivalents[0].rawStatus, 'Killed (test timeout)')
    } finally {
      fx.cleanup()
    }
  })

  it('rejects source fingerprint drift on disk, stale reports, missing report source, and empty mutant arrays', () => {
    const fx = makeFixture({
      source: SAMPLE_SOURCE,
      equivalents: [SAMPLE_EQ],
      mutants: [
        { id: '1', mutatorName: 'EqualityOperator', replacement: 'a >= b', location: EQ_LOC, status: 'Survived' },
      ],
    })
    try {
      // Report missing `source` must fail (never silently skip fingerprint verification).
      fs.writeFileSync(
        path.join(fx.dir, 'reports/mutation/mutation.json'),
        JSON.stringify({ schemaVersion: '1', files: { 'src/sample.ts': { language: 'ts', mutants: [{ id: '1', mutatorName: 'EqualityOperator', replacement: 'a >= b', location: EQ_LOC, status: 'Survived' }] } } }),
        'utf8',
      )
      const noSource = evaluateMutationGate({ rootDir: fx.dir, expectedFiles: ['src/sample.ts'], variant: 'clock' })
      assert.equal(noSource.passed, false)
      assert.match(noSource.errors.join('\n'), /missing source text/)

      // Empty mutants array for a required mutated file must fail even if ledger has 0 entries for it.
      fs.writeFileSync(path.join(fx.dir, 'mutation-equivalents.json'), JSON.stringify({ schemaVersion: 1, files: {}, equivalents: [] }), 'utf8')
      fs.writeFileSync(
        path.join(fx.dir, 'reports/mutation/mutation.json'),
        JSON.stringify({ schemaVersion: '1', files: { 'src/sample.ts': { language: 'ts', source: SAMPLE_SOURCE, mutants: [] } } }),
        'utf8',
      )
      const emptyMutants = evaluateMutationGate({ rootDir: fx.dir, expectedFiles: ['src/sample.ts'], variant: 'clock' })
      assert.equal(emptyMutants.passed, false)
      assert.match(emptyMutants.errors.join('\n'), /0 mutants/)

      // Restore ledger & valid report, then edit disk source -> both ledger drift and stale report fail.
      fs.writeFileSync(path.join(fx.dir, 'mutation-equivalents.json'), JSON.stringify({ schemaVersion: 1, files: { 'src/sample.ts': { sha256: computeSourceSha256(SAMPLE_SOURCE) } }, equivalents: [SAMPLE_EQ] }), 'utf8')
      fs.writeFileSync(path.join(fx.dir, 'reports/mutation/mutation.json'), JSON.stringify({ schemaVersion: '1', files: { 'src/sample.ts': { language: 'ts', source: SAMPLE_SOURCE, mutants: [{ id: '1', mutatorName: 'EqualityOperator', replacement: 'a >= b', location: EQ_LOC, status: 'Survived' }] } } }), 'utf8')
      fs.writeFileSync(path.join(fx.dir, 'src/sample.ts'), SAMPLE_SOURCE + '// trailing comment\n', 'utf8')
      const drifted = evaluateMutationGate({ rootDir: fx.dir, expectedFiles: ['src/sample.ts'], variant: 'clock' })
      assert.equal(drifted.passed, false)
      assert.ok(drifted.fingerprintMismatches.length >= 2)
    } finally {
      fx.cleanup()
    }
  })

  it('rejects non-canonical paths, duplicate normalized report keys, duplicate allowlisted mutants, and no-op ledger entries', () => {
    assert.equal(isCanonicalRelPath('src/clock.ts'), true)
    assert.equal(isCanonicalRelPath('./src/clock.ts'), false)
    assert.equal(isCanonicalRelPath('src\\clock.ts'), false)
    assert.equal(isCanonicalRelPath('../src/clock.ts'), false)

    const fx = makeFixture({
      source: SAMPLE_SOURCE,
      equivalents: [SAMPLE_EQ],
      mutants: [
        { id: '1', mutatorName: 'EqualityOperator', replacement: 'a >= b', location: EQ_LOC, status: 'Survived' },
        { id: '2', mutatorName: 'EqualityOperator', replacement: 'a >= b', location: EQ_LOC, status: 'Killed', killedBy: ['t1'] },
      ],
    })
    try {
      const dupMutant = evaluateMutationGate({ rootDir: fx.dir, expectedFiles: ['src/sample.ts'], variant: 'clock' })
      assert.equal(dupMutant.passed, false)
      assert.match(dupMutant.errors.join('\n'), /Duplicate mutant/)

      // Duplicate normalized keys in report.files must fail.
      fs.writeFileSync(
        path.join(fx.dir, 'reports/mutation/mutation.json'),
        JSON.stringify({
          schemaVersion: '1',
          files: {
            'src/sample.ts': { language: 'ts', source: SAMPLE_SOURCE, mutants: [{ id: '1', mutatorName: 'EqualityOperator', replacement: 'a >= b', location: EQ_LOC, status: 'Survived' }] },
            './src/sample.ts': { language: 'ts', source: SAMPLE_SOURCE, mutants: [] },
          },
        }),
        'utf8',
      )
      const dupReportFile = evaluateMutationGate({ rootDir: fx.dir, expectedFiles: ['src/sample.ts'], variant: 'clock' })
      assert.equal(dupReportFile.passed, false)
      assert.match(dupReportFile.errors.join('\n'), /Duplicate file entry/)

      // No-op ledger entry (original === replacement) and non-canonical ledger path must fail.
      fs.writeFileSync(
        path.join(fx.dir, 'mutation-equivalents.json'),
        JSON.stringify({
          schemaVersion: 1,
          files: { './src/sample.ts': { sha256: computeSourceSha256(SAMPLE_SOURCE) }, 'src/sample.ts': { sha256: computeSourceSha256(SAMPLE_SOURCE) } },
          equivalents: [{ ...SAMPLE_EQ, replacement: SAMPLE_EQ.original }],
        }),
        'utf8',
      )
      const badLedger = validateLedger({ rootDir: fx.dir, expectedFiles: ['src/sample.ts'], variant: 'clock' })
      assert.equal(badLedger.valid, false)
      assert.match(badLedger.errors.join('\n'), /canonical POSIX/)
      assert.match(badLedger.errors.join('\n'), /no-op/)
    } finally {
      fx.cleanup()
    }
  })

  it('rejects missing reports with consistent result shape, incomplete mutants, scope mismatches, and bad CLI flags', () => {
    assert.throws(() => parseArgs(['--report']), /Missing value for --report/)
    assert.throws(() => parseArgs(['--report', '--variant', 'all']), /Missing value for --report/)
    assert.throws(() => parseArgs(['--variant', 'bogus']), /Unsupported CLOCK_VARIANT/)
    assert.throws(() => parseArgs(['--bogus']), /Unknown argument: --bogus/)

    const fx = makeFixture({
      source: SAMPLE_SOURCE,
      equivalents: [SAMPLE_EQ],
      mutants: [
        { id: '1', mutatorName: 'EqualityOperator', replacement: 'a >= b', location: EQ_LOC, status: 'Survived' },
        { id: '2', mutatorName: 'BlockStatement', replacement: '{}', location: EQ_LOC, status: 'NoCoverage' },
        { id: '3', mutatorName: 'BlockStatement', replacement: '{}', location: EQ_LOC, status: 'Pending' },
      ],
    })
    try {
      const incomplete = evaluateMutationGate({ rootDir: fx.dir, expectedFiles: ['src/sample.ts'], variant: 'clock' })
      assert.equal(incomplete.passed, false)
      assert.equal(incomplete.unexpectedIncomplete.length, 2)

      const missingFile = evaluateMutationGate({ rootDir: fx.dir, expectedFiles: ['src/sample.ts', 'src/missing.ts'], variant: 'clock' })
      assert.equal(missingFile.passed, false)
      assert.ok(missingFile.scopeViolations.length >= 1)

      fs.rmSync(path.join(fx.dir, 'reports/mutation/mutation.json'))
      const missingReport = evaluateMutationGate({ rootDir: fx.dir, expectedFiles: ['src/sample.ts'], variant: 'clock' })
      assert.equal(missingReport.passed, false)
      assert.deepEqual(missingReport.unexpectedSurvivors, [])
      assert.deepEqual(missingReport.staleEquivalents, [])
      assert.match(missingReport.errors.join('\n'), /Missing Stryker JSON report/)
    } finally {
      fx.cleanup()
    }
  })

  it('rejects unlisted src/**/*.ts files and non-source files in ledger.files during default-scope validation', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apack-mutation-scope-'))
    try {
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'src/clock.ts'), SAMPLE_SOURCE, 'utf8')
      fs.writeFileSync(path.join(dir, 'src/testing.ts'), SAMPLE_SOURCE, 'utf8')
      fs.writeFileSync(path.join(dir, 'src/index.ts'), 'export {}\n', 'utf8')
      fs.writeFileSync(path.join(dir, 'src/unlisted.ts'), SAMPLE_SOURCE, 'utf8')
      fs.writeFileSync(path.join(dir, 'README.md'), '# readme\n', 'utf8')
      fs.writeFileSync(
        path.join(dir, 'mutation-equivalents.json'),
        JSON.stringify({
          schemaVersion: 1,
          files: {
            'README.md': { sha256: computeSourceSha256('# readme\n') },
          },
          equivalents: [{
            file: 'README.md',
            location: { start: { line: 1, column: 1 }, end: { line: 1, column: 8 } },
            mutatorName: 'StringLiteral',
            original: '# readme',
            replacement: '""',
            reason: 'Non-source file should be rejected by default-scope ledger validation.',
          }],
        }, null, 2),
        'utf8',
      )

      const checked = validateLedger({ rootDir: dir, variant: 'clock' })
      assert.equal(checked.valid, false)
      assert.match(checked.errors.join('\n'), /Unlisted source file.*src\/unlisted\.ts/)
      assert.match(checked.errors.join('\n'), /not a known mutated source file.*README\.md/)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('validates the repository mutation-equivalents.json and confirms all src/ files are accounted for', () => {
    const checked = validateLedger({ rootDir: REPO_ROOT, variant: 'all' })
    assert.equal(checked.valid, true, checked.errors.join('\n'))
    assert.equal(checked.directiveViolations.length, 0)
    assert.equal(checked.fingerprintMismatches.length, 0)
    assert.equal(checked.scopeViolations.length, 0)
    assert.equal(checked.scopedLedgerEntries.length, 12)
  })
})
