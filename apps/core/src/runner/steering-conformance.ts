import assert from 'node:assert/strict';

import type { RunnerOutputFrame } from './runner-frame.js';
import {
  STEERING_FRAMING,
  type SteeringCloseReason,
  type SteeringInput,
} from './steering-inbox.js';

export interface SteeringObservation {
  /** Actual model inputs, in order, captured at the SDK/model boundary. */
  modelInputs: readonly string[];
  frames: readonly RunnerOutputFrame[];
  shownText: string;
  undelivered: readonly SteeringInput[];
}

/**
 * The harness drives the real runner or inline lane and fakes only its SDK or
 * model. Methods wait for observed events with a timeout, never fixed sleeps.
 * Tool completion means its result has reached the engine. In the crash case,
 * hold the SDK's next assistant event or the next model entry.
 * Observations must come from that boundary and real runner output, not an
 * inbox or receipt implemented by the fake. dispose owns processes and files.
 */
export interface SteeringAdapterHarness {
  start(options: { subagent: boolean; scheduled: boolean }): Promise<void>;
  startToolBatch(count: number): Promise<void>;
  send(input: SteeringInput): Promise<void>;
  finishTool(index: number): Promise<void>;
  emitFinalText(text: string): Promise<void>;
  finishAnswer(): Promise<void>;
  waitForNextModelStep(): Promise<void>;
  holdStepConfirmation(): Promise<void>;
  waitForSteeringContext(): Promise<void>;
  close(reason: SteeringCloseReason): Promise<void>;
  crash(): Promise<void>;
  observe(): SteeringObservation;
  dispose(): Promise<void>;
}

export interface SteeringConformanceTests {
  describe(name: string, tests: () => void): void;
  it(name: string, test: () => Promise<void>): void;
}

const first: SteeringInput = {
  commandId: 'correction',
  messages: [{ messageId: 'message-a', providerRef: 'native-a' }],
  renderedText: '  <message>Use the other file.</message>\n',
};
const newest: SteeringInput = {
  commandId: 'follow-up',
  messages: [
    { messageId: 'message-b', providerRef: 'native-b' },
    { messageId: 'message-c', providerRef: 'native-c' },
  ],
  renderedText: '<message>Also check staging.</message>',
};

function delivered(observation: SteeringObservation): string[] {
  return observation.frames.flatMap((frame) => frame.deliveredCommandIds ?? []);
}

/** Register this same suite for each engine's runner and inline lane. */
export function defineSteeringConformance(
  name: string,
  tests: SteeringConformanceTests,
  createHarness: () => Promise<SteeringAdapterHarness>,
): void {
  tests.describe(name, () => {
    function scenario(
      title: string,
      run: (harness: SteeringAdapterHarness) => Promise<void>,
    ): void {
      tests.it(title, async () => {
        const harness = await createHarness();
        try {
          await run(harness);
        } finally {
          await harness.dispose();
        }
      });
    }

    for (const count of [1, 2]) {
      scenario(
        `steers after all ${count} tools finish before the next step`,
        async (h) => {
          await h.start({ subagent: false, scheduled: false });
          await h.startToolBatch(count);
          await h.send(first);
          assert.deepEqual(delivered(h.observe()), []);
          for (let index = 0; index < count; index++) {
            await h.finishTool(index);
            if (index < count - 1) {
              assert.deepEqual(delivered(h.observe()), []);
              assert.ok(
                !h
                  .observe()
                  .modelInputs.some((text) =>
                    text.includes(first.renderedText),
                  ),
              );
            }
          }
          await h.waitForNextModelStep();
          const result = h.observe();
          assert.ok(
            result.modelInputs.some((text) =>
              text.includes(
                STEERING_FRAMING.before +
                  first.renderedText +
                  STEERING_FRAMING.after,
              ),
            ),
          );
          assert.deepEqual(delivered(result), [first.commandId]);
          assert.ok(!result.frames.some((frame) => frame.continuedByFollowup));
        },
      );
    }

    scenario(
      'keeps shown final text and replies to the newest follow-up next',
      async (h) => {
        await h.start({ subagent: false, scheduled: false });
        await h.emitFinalText('Text already shown.');
        await h.send(first);
        await h.send(newest);
        await h.finishAnswer();
        await h.waitForNextModelStep();
        const result = h.observe();
        assert.ok(result.shownText.startsWith('Text already shown.'));
        assert.deepEqual(delivered(result), [
          first.commandId,
          newest.commandId,
        ]);
        const fallbacks = result.frames.filter(
          (frame) => frame.continuedByFollowup,
        );
        assert.equal(fallbacks.length, 1);
        assert.deepEqual(fallbacks[0].followupReplyTarget, newest.messages[1]);
        assert.ok(
          result.modelInputs.some(
            (text) =>
              text.includes(first.renderedText) &&
              text.includes(newest.renderedText),
          ),
        );
      },
    );

    scenario(
      'stop during tools returns unread input without delivery',
      async (h) => {
        await h.start({ subagent: false, scheduled: false });
        await h.startToolBatch(2);
        await h.send(first);
        await h.close('stop');
        const result = h.observe();
        assert.deepEqual(delivered(result), []);
        assert.deepEqual(result.undelivered, [first]);
        assert.ok(!result.frames.some((frame) => frame.continuedByFollowup));
      },
    );

    scenario(
      'crash after context injection before confirmation leaves input unread',
      async (h) => {
        await h.start({ subagent: false, scheduled: false });
        await h.startToolBatch(1);
        await h.send(first);
        await h.holdStepConfirmation();
        await h.finishTool(0);
        await h.waitForSteeringContext();
        assert.deepEqual(delivered(h.observe()), []);
        await h.crash();
        assert.deepEqual(delivered(h.observe()), []);
        assert.deepEqual(h.observe().undelivered, [first]);
      },
    );

    for (const mode of ['subagent', 'scheduled'] as const) {
      scenario(`${mode} ignores mid-turn steering`, async (h) => {
        await h.start({
          subagent: mode === 'subagent',
          scheduled: mode === 'scheduled',
        });
        await h.startToolBatch(1);
        await h.send(first);
        await h.finishTool(0);
        await h.waitForNextModelStep();
        const result = h.observe();
        assert.deepEqual(delivered(result), []);
        assert.ok(
          !result.modelInputs.some((text) => text.includes(first.renderedText)),
        );
        assert.ok(!result.frames.some((frame) => frame.continuedByFollowup));
      });
    }
  });
}
