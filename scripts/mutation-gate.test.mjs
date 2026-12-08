import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { computeSourceSha256, evaluateMutationGate, extractLocationText, validateLedger } from './mutation-gate.mjs'

const REPO_ROOT = path.resolve(import.meta.dirname, '..')

const makeFixture = ({ source, mutants, equivalents, extraFiles = {}, reportFileOverrides }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apack-mutation-gate-'))
  const fileRel = 'src/sample.ts'
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(dir, fileRel), source, 'utf8')
  for (const [rel, content] of Object.entries(extraFiles)) {
    const abs = path.join(dir, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content, 'utf8')
  }

  const ledger = {
    schemaVersion: 1,
    files: { [fileRel]: { sha256: computeSourceSha256(source) } },
    equivalents,
  }
  fs.writeFileSync(path.join(dir, 'mutation-equivalents.json'), JSON.stringify(ledger, null, 2), 'utf8')

  const report = {
    schemaVersion: '1',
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

describe('scripts/mutation-gate.mjs', () => {
  it('extracts exact 1-based Stryker source slices across single and multi-line ranges', () => {
    assert.equal(extractLocationText(SAMPLE_SOURCE, EQ_LOC), 'a > b')
    const multi = 'line1\n  foo(\n    bar)\n'
    assert.equal(
      extractLocationText(multi, { start: { line: 2, column: 3 }, end: { line: 3, column: 9 } }),
      'foo(\n    bar)',
    )
  })

  it('passes when every survivor matches an exact source-bound equivalent and preserves raw counts/score', () => {
    const fx = makeFixture({
      source: SAMPLE_SOURCE,
      equivalents: [{
        file: 'src/sample.ts',
        location: EQ_LOC,
        mutatorName: 'EqualityOperator',
        original: 'a > b',
        replacement: 'a >= b',
        reason: 'Equal arguments return the identical value on either ternary branch.',
      }],
      mutants: [
        { id: '1', mutatorName: 'EqualityOperator', replacement: 'a >= b', location: EQ_LOC, status: 'Survived' },
        { id: '2', mutatorName: 'EqualityOperator', replacement: 'a <= b', location: EQ_LOC, status: 'Killed' },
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
      equivalents: [{
        file: 'src/sample.ts',
        location: EQ_LOC,
        mutatorName: 'EqualityOperator',
        original: 'a > b',
        replacement: 'a >= b',
        reason: 'Equal arguments return the identical value on either ternary branch.',
      }],
      mutants: [
        { id: '1', mutatorName: 'EqualityOperator', replacement: 'a >= b', location: EQ_LOC, status: 'Survived' },
        // Same line, same location, same mutatorName, DIFFERENT replacement (behavior-changing): must fail!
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
      equivalents: [{
        file: 'src/sample.ts',
        location: loc,
        mutatorName: 'EqualityOperator',
        original: 'a > b',
        replacement: 'a >= b',
        reason: 'Equal arguments return the identical value on either ternary branch.',
      }],
      mutants: [
        { id: '1', mutatorName: 'EqualityOperator', replacement: 'a >= b', location: loc, status: 'Ignored', statusReason: 'Ignored by comment' },
      ],
    })
    try {
      const res = evaluateMutationGate({ rootDir: fx.dir, expectedFiles: ['src/sample.ts'], variant: 'clock' })
      assert.equal(res.passed, false)
      assert.equal(res.directiveViolations.length, 1)
      assert.equal(res.unexpectedIgnored.length, 1)
    } finally {
      fx.cleanup()
    }
  })

  it('rejects exclusion drift when an allowlisted equivalent is killed or missing, while allowing Timeout equivalents', () => {
    const fx = makeFixture({
      source: SAMPLE_SOURCE,
      equivalents: [{
        file: 'src/sample.ts',
        location: EQ_LOC,
        mutatorName: 'EqualityOperator',
        original: 'a > b',
        replacement: 'a >= b',
        reason: 'Equal arguments return the identical value on either ternary branch.',
      }],
      mutants: [
        { id: '1', mutatorName: 'EqualityOperator', replacement: 'a >= b', location: EQ_LOC, status: 'Killed' },
      ],
    })
    try {
      const killed = evaluateMutationGate({ rootDir: fx.dir, expectedFiles: ['src/sample.ts'], variant: 'clock' })
      assert.equal(killed.passed, false)
      assert.equal(killed.staleEquivalents.length, 1)
      assert.match(killed.staleEquivalents[0], /was killed/)

      // Timeout on an allowlisted equivalent (e.g. proof suite exceeding timeoutMS) is accepted and stays Timeout in rawStryker.
      const timeoutReport = {
        schemaVersion: '1',
        files: {
          'src/sample.ts': {
            language: 'ts',
            source: SAMPLE_SOURCE,
            mutants: [
              { id: '1', mutatorName: 'EqualityOperator', replacement: 'a >= b', location: EQ_LOC, status: 'Timeout' },
            ],
          },
        },
      }
      fs.writeFileSync(path.join(fx.dir, 'reports/mutation/mutation.json'), JSON.stringify(timeoutReport, null, 2), 'utf8')
      const timedOut = evaluateMutationGate({ rootDir: fx.dir, expectedFiles: ['src/sample.ts'], variant: 'clock' })
      assert.equal(timedOut.passed, true, timedOut.errors.join('\n'))
      assert.equal(timedOut.rawStryker.timeout, 1)
      assert.equal(timedOut.rawStryker.survived, 0)
      assert.equal(timedOut.matchedEquivalents[0].rawStatus, 'Timeout')

      // Vitest per-test timeout reported by Stryker as Killed with "Test timed out in ...ms." is also a timeout artifact,
      // not an assertion kill; rawStryker.killed remains unmodified while the equivalent is accepted.
      const vitestTimeoutReport = {
        schemaVersion: '1',
        files: {
          'src/sample.ts': {
            language: 'ts',
            source: SAMPLE_SOURCE,
            mutants: [
              {
                id: '1',
                mutatorName: 'EqualityOperator',
                replacement: 'a >= b',
                location: EQ_LOC,
                status: 'Killed',
                statusReason: 'Test timed out in 60000ms.\nIf this is a long-running test, pass a timeout value.',
              },
            ],
          },
        },
      }
      fs.writeFileSync(path.join(fx.dir, 'reports/mutation/mutation.json'), JSON.stringify(vitestTimeoutReport, null, 2), 'utf8')
      const vitestTimedOut = evaluateMutationGate({ rootDir: fx.dir, expectedFiles: ['src/sample.ts'], variant: 'clock' })
      assert.equal(vitestTimedOut.passed, true, vitestTimedOut.errors.join('\n'))
      assert.equal(vitestTimedOut.rawStryker.killed, 1)
      assert.equal(vitestTimedOut.matchedEquivalents[0].rawStatus, 'Killed (test timeout)')
    } finally {
      fx.cleanup()
    }
  })

  it('rejects source fingerprint drift on disk and stale Stryker reports', () => {
    const fx = makeFixture({
      source: SAMPLE_SOURCE,
      equivalents: [{
        file: 'src/sample.ts',
        location: EQ_LOC,
        mutatorName: 'EqualityOperator',
        original: 'a > b',
        replacement: 'a >= b',
        reason: 'Equal arguments return the identical value on either ternary branch.',
      }],
      mutants: [
        { id: '1', mutatorName: 'EqualityOperator', replacement: 'a >= b', location: EQ_LOC, status: 'Survived' },
      ],
    })
    try {
      // Edit disk source after ledger & report were recorded -> both ledger drift and stale report must fail.
      fs.writeFileSync(path.join(fx.dir, 'src/sample.ts'), SAMPLE_SOURCE + '// trailing comment\n', 'utf8')
      const res = evaluateMutationGate({ rootDir: fx.dir, expectedFiles: ['src/sample.ts'], variant: 'clock' })
      assert.equal(res.passed, false)
      assert.ok(res.fingerprintMismatches.length >= 2)
    } finally {
      fx.cleanup()
    }
  })

  it('rejects missing reports, NoCoverage/RuntimeError/Pending mutants, and scope mismatches', () => {
    const fx = makeFixture({
      source: SAMPLE_SOURCE,
      equivalents: [{
        file: 'src/sample.ts',
        location: EQ_LOC,
        mutatorName: 'EqualityOperator',
        original: 'a > b',
        replacement: 'a >= b',
        reason: 'Equal arguments return the identical value on either ternary branch.',
      }],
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
      assert.match(missingReport.errors.join('\n'), /Missing Stryker JSON report/)
    } finally {
      fx.cleanup()
    }
  })

  it('validates the repository mutation-equivalents.json against current src/ files', () => {
    const checked = validateLedger({ rootDir: REPO_ROOT, variant: 'all' })
    assert.equal(checked.valid, true, checked.errors.join('\n'))
    assert.equal(checked.directiveViolations.length, 0)
    assert.equal(checked.fingerprintMismatches.length, 0)
    assert.ok(checked.scopedLedgerEntries.length > 0)
  })
})
