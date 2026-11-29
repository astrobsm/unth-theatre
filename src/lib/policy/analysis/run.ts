// ============================================================
// Running the analysis: three passes, counted and capped
// ------------------------------------------------------------
// Per-section, then cross-section, then synthesis. Every pass is validated in
// ./validate.ts before anything is stored as a finding, and a run that fails
// validation is kept as FAILED_VALIDATION with its reasons rather than retried
// quietly -- a prompt that has started inventing support is something the
// Chairman needs told, not something to paper over.
//
// MONEY. This spends real money on somebody else's account, per run, at the
// Chairman's click. So: the input is token-counted with the API's own counter
// before anything is sent, the estimate is refused outright above a ceiling,
// and the accumulated cost is re-checked after every single call so a long
// policy cannot run away. The ceiling is an environment variable because the
// right number is the hospital's to choose, not mine.
//
// NO TEMPERATURE. The specification asks for "a low temperature"; the parameter
// is rejected with a 400 on every current model. What it was reaching for --
// output that does not wander -- comes instead from structured outputs, which
// constrain the response to the schema by construction, and from effort, which
// is the real control over how hard the model works.
// ============================================================

import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';

import { Prisma } from '@prisma/client';

import prisma from '@/lib/prisma';

import {
  CROSS_SECTION_PROMPT,
  PROMPT_VERSION,
  SYNTHESIS_PROMPT,
  SYSTEM_PROMPT,
  sectionInstruction,
} from './prompt';
import {
  MINIMUM_FOR_ANALYSIS,
  crossSectionSchema,
  sectionAnalysisSchema,
  synthesisCoreSchema,
  type CrossSectionAnalysis,
  type SectionAnalysis,
  type Synthesis,
  type SynthesisCore,
} from './schema';
import {
  crossSectionInput,
  inputSnapshotHash,
  loadSectionInputs,
  worthAnalysing,
  type SectionInput,
} from './input';
import {
  validateCrossSection,
  validateSectionAnalysis,
  validateSynthesis,
  type Correction,
  type Violation,
} from './validate';

export const MODEL = 'claude-opus-5-5';

/** Claude Opus 5.5, US cents per million tokens. */
const CENTS_PER_M_INPUT = 400;
const CENTS_PER_M_OUTPUT = 2000;

/** Default ceiling for one run: five US dollars. */
const DEFAULT_MAX_CENTS = 500;

/**
 * What a whole ROUND may spend, across every run it ever starts. $15.00.
 *
 * The per-run ceiling cannot see this and never could. A run refused on
 * validation is not resumable, so each press after a refusal opens a NEW run
 * with a FRESH ceiling -- four runs in an evening is four ceilings, which is
 * four times the figure anyone agreed to. On 29 November 2026 the Committee's
 * round had cost about $10.65 over four runs, each one individually inside
 * its limit, and the owner had no way to see the total.
 *
 * Set by the Chairman at fifteen dollars on 29 November 2026, and raised by
 * him to eighteen the same day: the round had reached $13.97 with only the
 * two summary passes left, and a limit that stops a call halfway spends the
 * money without buying the answer. Raise it with
 * POLICY_ANALYSIS_ROUND_MAX_CENTS, deliberately, when a round genuinely needs
 * more -- the refusal says so and names both figures.
 */
const DEFAULT_ROUND_MAX_CENTS = 1800;

/** How many section calls run at once. */
const CONCURRENCY = 4;

/**
 * The output budget for one call. THINKING COMES OUT OF THIS.
 *
 * At `effort: 'high'` the model's reasoning is charged to the same budget as
 * the JSON it then has to write, so a hard section can think its way through
 * most of the allowance and stop in the middle of a string. The SDK reports
 * that while PARSING -- "Unterminated string in JSON at position 6026" -- and
 * the position is the giveaway: six kilobytes is nothing like a limit, it is
 * where the money ran out.
 *
 * This was 16000, and on 29 November 2026 it ended a slice of the Committee's
 * round that had already cost $5.95. Doubled. Unused tokens cost nothing --
 * only what is generated is billed -- so a budget set too low buys no savings
 * whatever and throws away whole slices.
 */
const MAX_TOKENS = 32000;

/**
 * Stop starting new section calls after this long and hand back, so the caller
 * can come straight back for the rest.
 *
 * WHY THE RUN IS RESUMABLE AT ALL. The route may run for 300 seconds, and an
 * eighty-section policy at high effort does not finish in that. So the
 * per-section pass banks what it has, returns `done: false`, and the page
 * calls again. A resumed run finds the earlier one by its input snapshot hash
 * and skips the sections already analysed, so nothing is paid for twice. It
 * also means the Chairman watches a count climb instead of a spinner.
 *
 * WHY IT IS HELD WELL BELOW 300. The time held back is not slack: it pays for
 * the calls still in flight when the deadline passes, and for writing what
 * came back. A deadline equal to the function's own is a deadline that banks
 * nothing, which is exactly the failure this module shipped with.
 *
 * WHY 240 WAS STILL TOO LATE. On 28 November 2026 a slice was killed at the
 * full three hundred seconds -- `Vercel Runtime Timeout Error: Task timed out
 * after 300 seconds` -- and the page, handed an HTML error document where it
 * expected JSON, could say no more than "The analysis could not be run." Two
 * things ate the sixty-second margin. The clock used to start AFTER the
 * sections and every response had been read out of the database, so a slow
 * read was free; it now starts when the function does. And a call abandoned on
 * its own timeout was being RETRIED by the SDK, twice, each attempt allowed
 * the same timeout again -- so one twenty-second call at the end of the pass
 * could run for a minute past the deadline it was written to respect.
 */
const SOFT_DEADLINE_MS = 200_000;

/**
 * The least time a call is given, even at the very end of a slice.
 *
 * A call started with three seconds left is three seconds wasted; one started
 * with twenty has a chance. Below this the pass simply stops.
 */
const MIN_CALL_MS = 20_000;

/**
 * The least time worth starting the two summary calls with.
 *
 * They read every analysed section, so they are the longest calls in the run
 * and the only ones that cannot be split. Starting one with thirty seconds
 * left spends the money and loses the answer. Below this the pass hands back
 * and the next slice does them on a full budget -- the sections are banked by
 * then, so that costs nothing but a round trip.
 */
const SUMMARY_MIN_MS = 60_000;

/**
 * How long into the function the summary passes may still be running.
 *
 * The platform kills the function at 300 seconds (`maxDuration` on the
 * route). Nothing follows these two but a few small writes, so they may have
 * everything up to this -- rather than stopping at the soft deadline, which
 * is sized to let per-section calls land.
 */
const SUMMARY_DEADLINE_MS = 265_000;

/**
 * How many slices may try the two summary passes before the run gives up.
 *
 * They can be handed to the next slice like any other call, but unlike a
 * section they are not divisible: a pass that cannot finish in a slice cannot
 * finish in the next one either, and every attempt is billed for whatever it
 * generated before being abandoned. Two tries covers a bad minute on the
 * network. Twenty would quietly spend the round's whole allowance proving the
 * same thing over and over.
 */
const MAX_SUMMARY_ATTEMPTS = 2;

/**
 * Which approach to the summary passes the attempt count refers to.
 *
 * "It failed twice" is only a reason to stop while the thing being tried is
 * the same thing. Bump this whenever the summary passes are changed in a way
 * meant to make them fit -- a smaller input, a different split, another
 * model -- and a run that had given up gets its two tries back on the new
 * approach instead of refusing with the old verdict.
 *
 * 1: the whole section analyses, pretty-printed, at high effort.
 * 2: medium effort, and only the fields the synthesis actually reads.
 * 3: the model writes only the four fields that need judgement; the concerns,
 *    unit barriers and recommended values are assembled from the record.
 */
const SUMMARY_PLAN = 3;

/**
 * How often a working slice says "still here".
 *
 * The route refuses a second slice while one is in flight and decides that
 * from `updatedAt` being fresh within twenty seconds. A slice now works for
 * minutes and writes only when it banks, so without a heartbeat the row looks
 * abandoned for the whole time it is busy -- and the production logs show
 * overlapping slices do happen in practice (two timeouts thirty seconds apart,
 * not sixty). Two in flight would double the bill and race each other writing
 * proposed changes.
 */
const HEARTBEAT_MS = 10_000;

const maxCents = (): number => {
  const raw = Number(process.env.POLICY_ANALYSIS_MAX_CENTS);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_MAX_CENTS;
};

/** Exported so the screen can show the round's limit beside its total. */
export const roundMaxCents = (): number => {
  const raw = Number(process.env.POLICY_ANALYSIS_ROUND_MAX_CENTS);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_ROUND_MAX_CENTS;
};

const centsFor = (inputTokens: number, outputTokens: number): number =>
  (inputTokens / 1_000_000) * CENTS_PER_M_INPUT
  + (outputTokens / 1_000_000) * CENTS_PER_M_OUTPUT;

/**
 * What the synthesis actually needs to read from a section's analysis.
 *
 * It was given the whole thing -- every proposed change with its full current
 * and proposed policy text, and every response id, which is a 36-character
 * UUID repeated in each theme, concern and proposal. Over eighty sections
 * that is the bulk of the input, and NONE of it is used: the synthesis writes
 * prose about where the committee agrees, what it disputes and what must be
 * settled in the room. The wording of individual amendments is the decision
 * screen's business, and it reads them from the database.
 *
 * So the model was being asked to read a few hundred thousand tokens it had
 * no use for, before it could begin. The pass ran past the deadline twice on
 * 29 November 2026 and the round paid for both.
 *
 * The rationale of each proposed change is KEPT. That is the part that says
 * why a section is contested, and dropping it would cost the summary its
 * substance rather than its weight.
 */
const forSynthesis = (s: SectionAnalysis) => ({
  section_id: s.section_id,
  verdict: s.verdict,
  stance_counts: s.stance_counts,
  themes: s.themes.map((t) => ({
    summary: t.summary,
    units: t.units,
    voices: t.response_ids.length,
  })),
  critical_concerns: s.critical_concerns.map((c) => ({
    type: c.type,
    summary: c.summary,
    voices: c.response_ids.length,
  })),
  unit_conflicts: s.unit_conflicts.map((c) => ({ between: c.between, issue: c.issue })),
  decision_items: s.decision_items.map((d) => ({
    decision_item_id: d.decision_item_id,
    current_value: d.current_value,
    recommended_value: d.recommended_value,
    status: d.status,
    proposals: d.proposals.map((p) => ({ value: p.value, support: p.support })),
  })),
  proposed_changes: s.proposed_changes.map((c) => ({
    type: c.type,
    support_strength: c.support_strength,
    rationale: c.rationale,
  })),
});

export interface AnalysisOutcome {
  runId: string;
  status: 'RUNNING' | 'VALIDATED' | 'FAILED_VALIDATION' | 'FAILED_API';
  message: string;
  sectionsAnalysed: number;
  sectionsSkipped: number;
  proposedChanges: number;
  corrections: Correction[];
  violations: Violation[];
  inputTokens: number;
  outputTokens: number;
  costCents: number;
  /** False while sections remain; the caller should come straight back. */
  done: boolean;
  remaining: number;
}

interface Usage { inputTokens: number; outputTokens: number }

/** Run `tasks` with a small pool, preserving order. */
async function pooled<T, R>(
  items: T[],
  limit: number,
  work: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;

  const worker = async () => {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= items.length) return;
      out[i] = await work(items[i], i);
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * Did this call run out of its own time, rather than fail?
 *
 * Abandoning a slow call is routine housekeeping -- the section is left for
 * the next slice -- while a bad request, a refusal or a budget breach must
 * still stop the run. Telling the two apart is the difference between banking
 * twenty analysed sections and losing them.
 */
const ranOutOfTime = (err: unknown): boolean =>
  err instanceof Anthropic.APIConnectionTimeoutError
  || err instanceof Anthropic.APIUserAbortError
  || (err instanceof Error && err.name === 'AbortError');

/**
 * May this section simply be left for the next slice?
 *
 * The pass is resumable, so abandoning ONE section costs a retry on the next
 * slice; failing the run costs every section already analysed in this one.
 * Given that asymmetry, anything that is plausibly momentary -- a rate limit,
 * an overloaded model, a gateway hiccup, a call that ran out of its own time
 * -- is left behind rather than thrown.
 *
 * It cannot hide a broken deployment: a slice that analyses NO new section is
 * stopped below and reports the first error it swallowed, so a bad key or a
 * rejected parameter surfaces on the first press instead of looping.
 */
const leaveForNextSlice = (err: unknown): boolean => {
  if (ranOutOfTime(err)) return true;
  // A reply that arrived truncated. The SDK raises this while parsing, so it
  // is NOT an APIError and fell straight through to "fail the whole run",
  // taking with it every section the slice had already analysed and paid for.
  // One section coming back cut off is worth exactly one section's retry.
  if (err instanceof Error && /parse structured output/i.test(err.message)) return true;
  if (err instanceof Anthropic.APIError && typeof err.status === 'number') {
    return err.status === 408 || err.status === 409 || err.status === 429
      || err.status >= 500;
  }
  return false;
};

class BudgetExceeded extends Error {}
class Refused extends Error {
  constructor(readonly category: string | null, message: string) {
    super(message);
  }
}

export async function runPolicyAnalysis(opts: {
  roundId: string;
  actorId: string;
  actorName: string;
}): Promise<AnalysisOutcome> {
  // Started HERE, not after the database work below.
  //
  // Reading eighty sections, every response to them and every answer to every
  // open value is three queries against a pooled connection on another
  // continent, and it is not free. Measuring the slice from after that read
  // made the read invisible to the deadline while the platform was counting it
  // all along -- which is half the reason a slice died at three hundred
  // seconds with nothing saved.
  const startedAtMs = Date.now();
  const deadline = startedAtMs + SOFT_DEADLINE_MS;
  /**
   * The summary passes get the rest of the function, not the rest of the
   * slice. Nothing follows them but small database writes, and the soft
   * deadline exists to leave room for the per-section calls still in flight --
   * of which, by then, there are none.
   */
  const summaryDeadline = startedAtMs + SUMMARY_DEADLINE_MS;

  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error(
      'ANTHROPIC_API_KEY is not set on this deployment, so the analysis cannot run. '
      + 'Set it as a Vercel secret and in the theatre server .env.',
    );
  }

  const allInputs = await loadSectionInputs(opts.roundId);
  const inputs = worthAnalysing(allInputs);

  if (inputs.length === 0) {
    throw new Error(
      'No section has a single response yet, so there is nothing to analyse. '
      + 'Wait for the committee, or check that the round is open.',
    );
  }

  const client = new Anthropic();
  const snapshot = inputSnapshotHash(inputs);

  // Resume the run already under way on this exact input, if there is one. The
  // hash is what makes that safe: a different hash means the committee answered
  // more in between, which is a different analysis and starts afresh.
  //
  // FAILED_API COUNTS AS RESUMABLE, and that is not a detail. A run stopped by
  // the API itself -- a rate limit, an overloaded model, an account out of
  // credit -- is holding sections that have already been PAID FOR, banked in
  // its own output. Treating it as finished threw all of them away and charged
  // the hospital for them a second time on the next press. On 29 November 2026
  // the Committee's round reached 67 of 80 sections, about five dollars and
  // sixty cents of work, and an empty account stranded every one of them.
  //
  // FAILED_VALIDATION stays unresumable, deliberately. There the output itself
  // is what is in doubt, so continuing from it would build on the thing that
  // was refused.
  const resumable = await prisma.policyAnalysisRun.findFirst({
    where: {
      roundId: opts.roundId,
      status: { in: ['RUNNING', 'FAILED_API'] },
      inputSnapshotHash: snapshot,
      promptVersion: PROMPT_VERSION,
    },
    orderBy: { startedAt: 'desc' },
    select: { id: true, output: true, inputTokens: true, outputTokens: true },
  });

  if (resumable) {
    // It is under way again, and last time's complaint is no longer the news.
    await prisma.policyAnalysisRun.update({
      where: { id: resumable.id },
      data: { status: 'RUNNING', finishedAt: null, validationErrors: Prisma.DbNull },
    });
  }

  const run = resumable
    ?? (await prisma.policyAnalysisRun.create({
      data: {
        roundId: opts.roundId,
        model: MODEL,
        promptVersion: PROMPT_VERSION,
        inputSnapshotHash: snapshot,
        status: 'RUNNING',
        runById: opts.actorId,
        runByName: opts.actorName,
      },
      select: { id: true, output: true, inputTokens: true, outputTokens: true },
    }));

  const bankedOutput = (run.output ?? null) as
    | {
      sections?: SectionAnalysis[];
      corrections?: Correction[];
      /** How many slices have already tried the two summary passes. */
      summaryAttempts?: number;
      /** Which approach those attempts were made against. */
      summaryPlan?: number;
    }
    | null;
  const banked: SectionAnalysis[] = bankedOutput?.sections ?? [];
  // Attempts made against THIS approach. A count left over from a different
  // one says nothing about whether this will fit.
  const summaryAttempts: number = bankedOutput?.summaryPlan === SUMMARY_PLAN
    ? (bankedOutput?.summaryAttempts ?? 0)
    : 0;
  const bankedCorrections: Correction[] = bankedOutput?.corrections ?? [];
  const alreadyDone = new Set(banked.map((s) => s.section_id));

  // Cost carries forward, so the ceiling bounds the WHOLE analysis rather than
  // each slice of it. Otherwise a run resumed five times could spend five
  // times the cap without any single call noticing.
  const usage: Usage = {
    inputTokens: run.inputTokens ?? 0,
    outputTokens: run.outputTokens ?? 0,
  };
  const ceiling = maxCents();

  /** The sections this slice still has to do. */
  const todo = inputs.filter((i) => !alreadyDone.has(i.sectionId));

  const spend = () => centsFor(usage.inputTokens, usage.outputTokens);

  // What every OTHER run on this round has already cost. This run's own
  // carried spend is excluded, because `spend()` already holds it.
  const roundCeiling = roundMaxCents();
  const roundSpentBefore = (await prisma.policyAnalysisRun.aggregate({
    where: { roundId: opts.roundId, id: { not: run.id } },
    _sum: { costCents: true },
  }))._sum.costCents ?? 0;
  const roundSpend = () => roundSpentBefore + spend();

  /**
   * Request options for the two summary calls.
   *
   * They had NONE, which was wrong twice over. They are the longest calls in
   * the run and had no deadline at all, so one could outlive the function
   * that started it. And with no `timeout` the SDK works one out from
   * max_tokens: above about 21,333 it refuses to send at all, with
   * "Streaming is required for operations that may take longer than 10
   * minutes". Raising MAX_TOKENS to 32000 to stop replies being truncated
   * walked straight into that. Saying how long we are willing to wait answers
   * both: the SDK stops guessing, and the call cannot outlive its slice.
   */
  const summaryCallOptions = () => ({
    timeout: Math.max(MIN_CALL_MS, summaryDeadline - Date.now()),
    maxRetries: 0,
  });

  const chargeAndCheck = (u?: { input_tokens?: number; output_tokens?: number } | null) => {
    usage.inputTokens += u?.input_tokens ?? 0;
    usage.outputTokens += u?.output_tokens ?? 0;
    if (spend() > ceiling) {
      throw new BudgetExceeded(
        `The run passed its ceiling of ${(ceiling / 100).toFixed(2)} US dollars after `
        + `${Math.round(spend())} cents. Nothing further was sent.`,
      );
    }
    if (roundSpend() > roundCeiling) {
      throw new BudgetExceeded(
        `This ROUND has now cost ${(roundSpend() / 100).toFixed(2)} US dollars across `
        + `every run of it, which is past the round ceiling of `
        + `${(roundCeiling / 100).toFixed(2)}. Nothing further was sent, and everything `
        + 'analysed so far is saved. Raise POLICY_ANALYSIS_ROUND_MAX_CENTS if more '
        + 'spending on this round is intended.',
      );
    }
  };

  const fail = async (
    status: 'FAILED_API' | 'FAILED_VALIDATION',
    message: string,
    violations: Violation[],
    corrections: Correction[],
  ): Promise<AnalysisOutcome> => {
    await prisma.policyAnalysisRun.update({
      where: { id: run.id },
      data: {
        status,
        finishedAt: new Date(),
        validationErrors: { message, violations } as never,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        costCents: Math.round(spend()),
      },
    });
    return {
      runId: run.id,
      status,
      message,
      sectionsAnalysed: 0,
      sectionsSkipped: allInputs.length - inputs.length,
      proposedChanges: 0,
      corrections,
      violations,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      costCents: Math.round(spend()),
      done: true,
      remaining: 0,
    };
  };

  /**
   * A summary pass that did not come back.
   *
   * Every section is banked by the time these run, so the expensive work is
   * safe either way; what must not happen is the whole run being marked
   * failed over one slow call, or the same call being tried twenty times
   * because the page was told to carry on. So a transient failure hands back
   * as still-running work, and the attempt is counted in the run's own
   * output. After MAX_SUMMARY_ATTEMPTS it stops and says plainly that this
   * pass does not fit, which is a thing to fix in the code rather than to
   * keep paying to rediscover.
   */
  const handBackSummary = async (
    err: unknown,
    done: SectionAnalysis[],
    corrections: Correction[],
    which: string,
  ): Promise<AnalysisOutcome> => {
    if (!leaveForNextSlice(err)) throw err;
    const attempt = summaryAttempts + 1;
    await prisma.policyAnalysisRun.update({
      where: { id: run.id },
      data: {
        output: {
          sections: done,
          corrections,
          summaryAttempts: attempt,
          summaryPlan: SUMMARY_PLAN,
          partial: true,
        } as never,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        costCents: Math.round(spend()),
      },
    });
    if (attempt >= MAX_SUMMARY_ATTEMPTS) {
      return await fail(
        'FAILED_API',
        `The ${which} did not finish in time, ${attempt} passes running. Every section `
        + 'is analysed and saved, so none of that has to be paid for again — but the '
        + 'pass that reads them all together does not fit in the time this deployment '
        + 'allows one request. Pressing again will only spend more money on the same '
        + 'answer. This needs changing in the code, not retrying.',
        [],
        [],
      );
    }
    return {
      runId: run.id,
      status: 'RUNNING',
      message:
        `The ${which} did not come back in time. Every section is analysed and saved, `
        + 'so pressing Run again repeats only that one pass.',
      sectionsAnalysed: done.length,
      sectionsSkipped: allInputs.length - inputs.length,
      proposedChanges: 0,
      corrections,
      violations: [],
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      costCents: Math.round(spend()),
      done: false,
      remaining: 0,
    };
  };

  // Said every ten seconds, so the route can tell a slice that is working from
  // one the platform killed. A killed slice leaves no code behind to tidy up,
  // so the beat simply stops and the row goes stale within one interval --
  // which is the behaviour the concurrency guard was always written for.
  // The last beat is kept, because the slice has to wait for it before it can
  // declare itself finished: a beat whose write lands AFTER that would make
  // the row look alive again, and refuse the next slice.
  let lastBeat: Promise<unknown> = Promise.resolve();
  const heartbeat = setInterval(() => {
    lastBeat = prisma.policyAnalysisRun
      .update({ where: { id: run.id }, data: { status: 'RUNNING' } })
      .catch(() => undefined);
  }, HEARTBEAT_MS);

  try {
    // ── Pre-flight: count before spending ──────────────────────────────
    // The API's own counter, not a character estimate: the point of a ceiling
    // is that it is believed, and a guess that is wrong by 40% is not.
    const [systemCount, bodyCount] = await Promise.all([
      client.messages.countTokens({
        model: MODEL,
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: 'x' }],
      }),
      client.messages.countTokens({
        model: MODEL,
        // Only what is left to do. On a resumed run the sections already
        // analysed are paid for and banked; counting them again would refuse a
        // run for a cost it is not about to incur.
        messages: [{
          role: 'user',
          content: (todo.length > 0 ? todo : inputs).map((i) => i.rendered).join('\n\n'),
        }],
      }),
    ]);

    const estimatedInput = bodyCount.input_tokens + systemCount.input_tokens * todo.length;
    // A section analysis is a page or two of JSON, not a chapter.
    const estimatedOutput = 2500 * todo.length + 6000;
    // Against what has ALREADY been spent, so the ceiling bounds the whole
    // analysis and not each slice of it.
    const estimate = spend() + centsFor(estimatedInput, estimatedOutput);

    if (estimate > ceiling) {
      return await fail(
        'FAILED_API',
        `This analysis is estimated at about ${(estimate / 100).toFixed(2)} US dollars `
        + `across ${inputs.length} section(s), above the ceiling of `
        + `${(ceiling / 100).toFixed(2)}. Raise POLICY_ANALYSIS_MAX_CENTS if that is `
        + 'acceptable. Nothing further was sent.',
        [],
        [],
      );
    }

    // And the same question asked of the ROUND, before a penny is spent. The
    // point of a round ceiling is to be hit BEFORE the money goes, not after.
    if (roundSpentBefore + estimate > roundCeiling) {
      return await fail(
        'FAILED_API',
        `Earlier runs of this round have cost ${(roundSpentBefore / 100).toFixed(2)} US `
        + `dollars, and this pass is estimated at about ${(estimate / 100).toFixed(2)} `
        + `more, which together pass the round ceiling of `
        + `${(roundCeiling / 100).toFixed(2)}. Nothing was sent and nothing was charged. `
        + 'Everything analysed so far is saved. Raise POLICY_ANALYSIS_ROUND_MAX_CENTS if '
        + 'more spending on this round is intended.',
        [],
        [],
      );
    }

    // ── Pass 1: per section, resumable ─────────────────────────────────
    const allViolations: Violation[] = [];
    const allCorrections: Correction[] = [...bankedCorrections];
    /** Sections this slice gave up on, and why. Reported only if none landed. */
    const abandoned: Error[] = [];

    const analysed = await pooled(todo, CONCURRENCY, async (input) => {
      // Checked before each call rather than after: a call started past the
      // deadline is a call that gets killed mid-flight and paid for anyway.
      if (Date.now() > deadline) return undefined;

      // A deadline for the call itself, inside the slice's own.
      //
      // WHY THIS EXISTS. The check above stops a call from STARTING late;
      // nothing stops one already in flight, and that is precisely how this
      // module failed in production -- several calls running, none finished,
      // the whole function killed, not a section saved. A call that will not
      // come back in time has to be abandoned so the ones that did can be
      // written down.
      //
      // An abandoned call may still have been billed at the other end; what
      // it cannot do is take twenty finished sections down with it.
      let response;
      try {
        response = await client.beta.messages.parse({
          model: MODEL,
          max_tokens: MAX_TOKENS,
          // Opus 5.5 defaults to medium; this is judgement-heavy clustering of
          // clinicians' prose, so it is set explicitly.
          output_config: {
            effort: 'high',
            format: zodOutputFormat(sectionAnalysisSchema),
          },
          // Opted in by default: on a policy decline the API re-runs the same
          // request on a fallback model inside the same call, so one refused
          // section does not lose the whole run.
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          system: SYSTEM_PROMPT,
          messages: [{
            role: 'user',
            content: `${input.rendered}\n\n${sectionInstruction({
              sectionNumber: input.number,
              sectionTitle: input.title,
              responseCount: input.facts.engagedCount,
              minimumForAnalysis: MINIMUM_FOR_ANALYSIS,
            })}`,
          }],
        }, {
          timeout: Math.max(MIN_CALL_MS, deadline - Date.now()),
          // NO RETRIES, and this is the whole point of the option.
          //
          // `timeout` is per ATTEMPT, not per call. At the SDK's default of
          // two retries, a twenty-second call that times out is tried again
          // twice, twenty seconds each, and runs a full minute past the
          // deadline it was given -- which is how a slice written to hand back
          // at 240 seconds was still alive at 300. Here a retry buys nothing
          // anyway: the next slice starts the section afresh and pays for it
          // once.
          maxRetries: 0,
        });
      } catch (err) {
        // Out of time, rate-limited, or the model was busy. None of those is a
        // failure of the RUN. The section is left exactly as it was,
        // unanalysed and unbanked, and the next slice starts it afresh.
        if (!leaveForNextSlice(err)) throw err;
        abandoned.push(err instanceof Error ? err : new Error(String(err)));
        return undefined;
      }

      chargeAndCheck(response.usage);

      if (response.stop_reason === 'refusal') {
        throw new Refused(
          response.stop_details?.category ?? null,
          `The model declined to analyse section ${input.number ?? input.title}.`,
        );
      }

      const parsed = response.parsed_output as SectionAnalysis | null;
      if (!parsed) {
        throw new Error(
          `The analysis of section ${input.number ?? input.title} came back in a shape `
          + 'that does not match the schema.',
        );
      }

      const verdict = validateSectionAnalysis(parsed, input.facts);
      allCorrections.push(...verdict.corrections);
      if (!verdict.ok) {
        allViolations.push(
          ...verdict.violations.map((v) => ({
            ...v,
            where: `${input.number ? `section ${input.number}` : input.title}`
              + `${v.where ? `, ${v.where}` : ''}`,
          })),
        );
        return null;
      }
      return verdict.analysis;
    });

    if (allViolations.length > 0) {
      return await fail(
        'FAILED_VALIDATION',
        `The analysis was refused: ${allViolations.length} finding(s) could not be traced `
        + 'to the responses on file. Nothing from this run is shown as a finding. '
        + 'Re-run it, and if it fails the same way the prompt needs looking at.',
        allViolations,
        allCorrections,
      );
    }

    const sections = [
      ...banked,
      ...analysed.filter((a): a is SectionAnalysis => a != null),
    ];

    // ── Banked before going further ────────────────────────────────────
    // The per-section pass is the expensive one -- one call per section, and
    // this policy has twenty-two. If the two cheap passes below are then cut
    // off (a serverless function timeout, a dropped connection, a restart),
    // every one of those calls has been paid for and, without this, nothing
    // would have been stored: the run would sit at RUNNING with a null output
    // and the Chairman would press the button again and pay twice.
    //
    // So the validated findings are written now, with the usage so far. The
    // status stays RUNNING, so a cut-off run is still visibly incomplete
    // rather than passing as finished.
    await prisma.policyAnalysisRun.update({
      where: { id: run.id },
      data: {
        output: {
          sections,
          corrections: allCorrections,
          summaryAttempts,
          summaryPlan: SUMMARY_PLAN,
          partial: true,
        } as never,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        costCents: Math.round(spend()),
      },
    });

    const remaining = inputs.length - sections.length;

    // ── A pass that gained nothing stops here ──────────────────────────
    // Otherwise the page, told `done: false`, comes straight back and does
    // the same nothing again -- twenty times, each one a function invocation
    // and a fresh pre-flight token count. If calls were abandoned, the first
    // one says why; if none were, the slice spent its whole life reading the
    // database and the Chairman needs to know that rather than watch a
    // spinner.
    if (remaining > 0 && sections.length === banked.length) {
      const why = abandoned.length > 0
        ? `${abandoned.length} call(s) were abandoned. The first said: ${abandoned[0].message}`
        : 'No call finished inside the time this pass had.';
      return {
        runId: run.id,
        status: 'RUNNING',
        message:
          `This pass analysed no new section, so it stopped rather than repeat itself. ${why} `
          + `${banked.length} section(s) analysed earlier are saved and will not be paid for `
          + 'again. Press Run to carry on.',
        sectionsAnalysed: sections.length,
        sectionsSkipped: allInputs.length - inputs.length,
        proposedChanges: 0,
        corrections: allCorrections,
        violations: [],
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        costCents: Math.round(spend()),
        done: true,
        remaining,
      };
    }

    if (remaining > 0) {
      // Out of time, not out of work. The status stays RUNNING, the findings so
      // far are banked, and the caller comes back for the rest.
      return {
        runId: run.id,
        status: 'RUNNING',
        message:
          `Analysed ${sections.length} of ${inputs.length} sections so far. `
          + 'Continuing — nothing already done will be paid for again.',
        sectionsAnalysed: sections.length,
        sectionsSkipped: allInputs.length - inputs.length,
        proposedChanges: 0,
        corrections: allCorrections,
        violations: [],
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        costCents: Math.round(spend()),
        done: false,
        remaining,
      };
    }

    if (summaryDeadline - Date.now() < SUMMARY_MIN_MS) {
      return {
        runId: run.id,
        status: 'RUNNING',
        message:
          'Every section is analysed and saved. The two passes that read them all '
          + 'together need more time than is left in this one, so they are left for the '
          + 'next — nothing already done will be paid for again.',
        sectionsAnalysed: sections.length,
        sectionsSkipped: allInputs.length - inputs.length,
        proposedChanges: 0,
        corrections: allCorrections,
        violations: [],
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        costCents: Math.round(spend()),
        done: false,
        remaining: 0,
      };
    }

    // ── Pass 2: cross-section consistency ──────────────────────────────
    let crossResponse;
    try {
      crossResponse = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      // MEDIUM, where every section call is high. The judgement in this
      // module is in reading clinicians' prose, and that has already been
      // done and validated by the time these two passes run; they arrange
      // findings that are now facts. High effort here bought thinking time
      // that the slice did not have, and a pass abandoned at four minutes
      // produces nothing while being billed for everything it generated.
      output_config: { effort: 'medium', format: zodOutputFormat(crossSectionSchema) },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: CROSS_SECTION_PROMPT,
      messages: [{
        role: 'user',
        content: crossSectionInput({
          sections: inputs,
          analyses: sections.map((s) => ({
            sectionId: s.section_id,
            recommendedChanges: [
              ...s.proposed_changes.map((c) => `${c.type}: ${c.proposed_text}`),
              ...s.decision_items
                .filter((d) => d.recommended_value)
                .map((d) => `value for ${d.decision_item_id}: ${d.recommended_value}`),
            ],
          })),
        }),
      }],
      }, summaryCallOptions());
    } catch (err) {
      return await handBackSummary(err, sections, allCorrections, 'cross-section check');
    }
    chargeAndCheck(crossResponse.usage);
    if (crossResponse.stop_reason === 'refusal') {
      throw new Refused(
        crossResponse.stop_details?.category ?? null,
        'The model declined the cross-section consistency check.',
      );
    }
    const cross = (crossResponse.parsed_output as CrossSectionAnalysis | null)
      ?? { inconsistencies: [] };

    const knownSectionIds = new Set(allInputs.map((i) => i.sectionId));
    const crossVerdict = validateCrossSection(cross, knownSectionIds);
    if (!crossVerdict.ok) {
      return await fail(
        'FAILED_VALIDATION',
        'The consistency check named sections that are not in this policy.',
        crossVerdict.violations,
        allCorrections,
      );
    }

    // ── Pass 3: synthesis, from the VALIDATED findings only ────────────
    const participation = await prisma.policyInvitation.count({
      where: { roundId: opts.roundId, revokedAt: null },
    });
    const submitted = await prisma.policyInvitation.count({
      where: { roundId: opts.roundId, revokedAt: null, submittedAt: { not: null } },
    });
    const general = await prisma.policyGeneralResponse.findMany({
      where: { roundId: opts.roundId },
      select: {
        overallSupport: true,
        barriers: true,
        resourcesNeeded: true,
        concern1: true,
        concern2: true,
        concern3: true,
        invitation: { select: { inviteeRole: true, inviteeUnit: true } },
      },
    });

    let synthesisResponse;
    try {
      synthesisResponse = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      // Medium, for the reason given on the cross-section call above.
      output_config: { effort: 'medium', format: zodOutputFormat(synthesisCoreSchema) },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYNTHESIS_PROMPT,
      messages: [{
        role: 'user',
        content: [
          `PARTICIPATION: ${submitted} of ${participation} invited members submitted.`,
          '',
          'VALIDATED PER-SECTION FINDINGS:',
          // Not pretty-printed: the indentation was thousands of tokens of
          // spaces, paid for and read by nobody.
          JSON.stringify(sections.map(forSynthesis)),
          '',
          'CROSS-SECTION INCONSISTENCIES:',
          JSON.stringify(cross.inconsistencies),
          '',
          'WHAT EACH UNIT SAID ABOUT ITS OWN BARRIERS:',
          JSON.stringify(
            general.map((g) => ({
              unit: [g.invitation.inviteeRole, g.invitation.inviteeUnit]
                .filter(Boolean).join(', ') || 'Not stated',
              overall_support_1_to_5: g.overallSupport,
              barriers: g.barriers,
              resources_needed: g.resourcesNeeded,
              top_concerns: [g.concern1, g.concern2, g.concern3].filter(Boolean),
            })),
            null,
            1,
          ),
        ].join('\n'),
      }],
      }, summaryCallOptions());
    } catch (err) {
      return await handBackSummary(err, sections, allCorrections, 'synthesis');
    }
    chargeAndCheck(synthesisResponse.usage);
    if (synthesisResponse.stop_reason === 'refusal') {
      throw new Refused(
        synthesisResponse.stop_details?.category ?? null,
        'The model declined to write the synthesis.',
      );
    }
    const core = synthesisResponse.parsed_output as SynthesisCore | null;
    if (!core) {
      return await fail(
        'FAILED_API',
        'The synthesis came back in a shape that does not match the schema.',
        [],
        allCorrections,
      );
    }

    // The other three fields are not the model's to write. They are already
    // recorded, validated and attributed; restating them would be a second
    // chance to get them wrong, and it was what made this pass too long to
    // finish. A lone safety objection reaches the Chairman here in the words
    // the validator checked, not in a summary of itself.
    const synthesis: Synthesis = {
      ...core,
      critical_concerns: sections.flatMap((s) => s.critical_concerns.map((c) => ({
        type: c.type,
        summary: c.summary,
        section_id: s.section_id,
      }))),
      unit_barriers: general
        .map((g) => ({
          unit: [g.invitation.inviteeRole, g.invitation.inviteeUnit]
            .filter(Boolean).join(', ') || 'Not stated',
          barrier: (g.barriers ?? '').trim(),
          resources_needed: (g.resourcesNeeded ?? '').trim() || null,
        }))
        .filter((b) => b.barrier.length > 0),
      recommended_decision_values: sections.flatMap((s) => s.decision_items
        .filter((d) => d.recommended_value != null)
        .map((d) => ({
          decision_item_id: d.decision_item_id,
          recommended_value: d.recommended_value as string,
          note: d.rationale,
        }))),
    };

    const allDecisionItemIds = new Set(
      allInputs.flatMap((i) => Array.from(i.facts.decisionItemIds)),
    );
    const synthVerdict = validateSynthesis(synthesis, {
      sectionIds: knownSectionIds,
      decisionItemIds: allDecisionItemIds,
    });
    if (!synthVerdict.ok) {
      return await fail(
        'FAILED_VALIDATION',
        'The synthesis named a section or an open value that is not in this policy.',
        synthVerdict.violations,
        allCorrections,
      );
    }

    // ── Store ──────────────────────────────────────────────────────────
    const changeRows = sections.flatMap((s) =>
      s.proposed_changes.map((c) => ({
        analysisRunId: run.id,
        sectionId: s.section_id,
        type: c.type.toUpperCase() as 'WORDING' | 'VALUE' | 'ADD' | 'REMOVE',
        currentText: c.current_text,
        proposedText: c.proposed_text,
        rationale: c.rationale,
        supportingResponseIds: c.response_ids as never,
        supportStrength: c.support_strength.toUpperCase() as 'STRONG' | 'MODERATE' | 'WEAK',
        clinicalReviewRequired: c.clinical_review_required,
      })));

    await prisma.$transaction([
      prisma.policyAnalysisRun.update({
        where: { id: run.id },
        data: {
          status: 'VALIDATED',
          finishedAt: new Date(),
          output: {
            sections,
            crossSection: cross,
            synthesis,
            corrections: allCorrections,
          } as never,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          costCents: Math.round(spend()),
        },
      }),
      ...(changeRows.length > 0
        ? [prisma.policyProposedChange.createMany({ data: changeRows })]
        : []),
      prisma.policyReviewRound.update({
        where: { id: opts.roundId },
        data: { status: 'ANALYSED' },
      }),
    ]);

    return {
      runId: run.id,
      status: 'VALIDATED',
      message:
        `Analysed ${sections.length} section(s). ${changeRows.length} change(s) proposed, `
        + 'each one traceable to the responses it rests on. Nothing is applied until you '
        + 'accept it.',
      sectionsAnalysed: sections.length,
      sectionsSkipped: allInputs.length - inputs.length,
      proposedChanges: changeRows.length,
      corrections: allCorrections,
      violations: [],
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      costCents: Math.round(spend()),
      done: true,
      remaining: 0,
    };
  } catch (error) {
    if (error instanceof BudgetExceeded) {
      return fail('FAILED_API', error.message, [], []);
    }
    if (error instanceof Refused) {
      return fail(
        'FAILED_API',
        `${error.message} Safety category: ${error.category ?? 'not stated'}. `
        + 'This is the model declining, not a fault in the responses.',
        [],
        [],
      );
    }
    // Most specific first, so a rate limit is not reported as a bad request.
    if (error instanceof Anthropic.AuthenticationError) {
      return fail('FAILED_API', 'The Anthropic API key was rejected.', [], []);
    }
    if (error instanceof Anthropic.RateLimitError) {
      return fail(
        'FAILED_API',
        'The Anthropic API rate-limited this run. Wait a few minutes and run it again — '
        + 'nothing from the partial run is stored as a finding.',
        [],
        [],
      );
    }
    if (error instanceof Anthropic.BadRequestError) {
      return fail('FAILED_API', `The API refused the request: ${error.message}`, [], []);
    }
    if (error instanceof Anthropic.APIConnectionError) {
      return fail('FAILED_API', 'Could not reach the Anthropic API.', [], []);
    }
    if (error instanceof Anthropic.APIError) {
      // An empty account is not a fault in the analysis, and showing the raw
      // JSON of a 400 makes it look like one. Say what happened and what to
      // do: this one is settled in a browser, not in the code.
      if (/credit balance is too low/i.test(error.message)) {
        return fail(
          'FAILED_API',
          'The hospital\'s Anthropic account has run out of credit, so nothing further '
          + 'was sent and nothing further was charged. Everything analysed so far is '
          + 'saved. Add credit at console.anthropic.com under Plans & Billing, then '
          + 'press Run again and it will carry on from where it stopped.',
          [],
          [],
        );
      }
      return fail('FAILED_API', `Anthropic API error ${error.status}: ${error.message}`, [], []);
    }
    console.error('[policy/analysis] unexpected failure', error);
    return fail(
      'FAILED_API',
      error instanceof Error ? error.message : 'The analysis failed unexpectedly.',
      [],
      [],
    );
  } finally {
    // Every path out of here, including the ones that return a refusal, must
    // stop claiming to be alive -- otherwise the next press is refused with
    // "an analysis is already running" for twenty seconds of nothing.
    clearInterval(heartbeat);

    // AND CLEARING THE INTERVAL IS NOT ENOUGH. It stops the BEAT; it does not
    // make the row look idle. `updatedAt` is @updatedAt, so the last beat --
    // and the write that banked this slice's sections, which happens as the
    // slice ends -- leaves it a second or two old, and the page's next slice
    // arrives milliseconds after that. The guard read its own caller as a
    // concurrent request and refused it, every time, so every press bought
    // exactly one slice and then stopped. The Committee's round sat at 67 of
    // 80 for an evening on that.
    //
    // So say plainly that nothing is in flight any more, by pushing the row's
    // timestamp back past the guard's window. It cannot be said through the
    // model: Prisma overwrites @updatedAt with now() on every write it makes.
    // Nothing else reads this column -- the sync lane deliberately does not
    // (`src/lib/sync/earliestWins.ts`) -- so moving it costs nothing.
    try {
      await lastBeat;
      await prisma.$executeRawUnsafe(
        'UPDATE "policy_analysis_runs" SET "updatedAt" = NOW() - INTERVAL \'60 seconds\' WHERE "id" = $1',
        run.id,
      );
    } catch {
      // Not worth failing a finished slice over. The page retries a refusal
      // now rather than giving up, so the worst case is a short wait.
    }
  }
}
