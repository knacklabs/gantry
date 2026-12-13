import { describe, expect, it } from 'vitest';

import {
  SteeringInbox,
  type SteeringInput,
} from '@core/runner/steering-inbox.js';

const first: SteeringInput = {
  commandId: 'first',
  messages: [{ messageId: 'message-1', providerRef: 'native-1' }],
  renderedText: '  <message>Use the other file.</message>\n',
};
const next: SteeringInput = {
  commandId: 'next',
  messages: [
    { messageId: 'message-2', providerRef: 'native-2' },
    { messageId: 'message-3', providerRef: 'native-3' },
  ],
  renderedText: '<message>Also check staging.</message>',
};

describe('shared steering protocol', () => {
  it('takes a batch in order and delivers only after the next model step starts', () => {
    const inbox = new SteeringInbox();
    expect(inbox.takeForStep()).toBeNull();
    expect(inbox.accept(first)).toBe('buffered');
    expect(inbox.accept(next)).toBe('buffered');
    expect(inbox.takeForStep()?.items).toEqual([first, next]);
    expect(inbox.delivered()).toEqual([]);
    expect(inbox.takeForStep()).toBeNull();
    expect(inbox.confirmStep()).toEqual(['first', 'next']);
    expect(inbox.delivered()).toEqual(['first', 'next']);
    expect(inbox.confirmStep()).toEqual([]);
    expect(inbox.close('end')).toEqual([]);
  });

  it('wraps each rendered batch verbatim in the same steering instructions', () => {
    const inbox = new SteeringInbox();
    inbox.accept(first);
    inbox.accept(next);
    const before =
      '<user-steering>\nThe user sent this message while you were working. Treat it as instructions for the current turn. Keep text already shown, adjust the rest of your answer, and briefly acknowledge the change. Continue the current task unless the user changes it.\n';
    expect(inbox.takeForStep()?.text).toBe(
      before +
        '  <message>Use the other file.</message>\n' +
        '\n</user-steering>\n' +
        before +
        '<message>Also check staging.</message>\n</user-steering>',
    );
  });

  it.each(['stop', 'end'] as const)(
    'close(%s) returns in-flight then pending input without false delivery',
    (reason) => {
      const inbox = new SteeringInbox();
      inbox.accept(first);
      expect(inbox.takeForStep()?.items).toEqual([first]);
      inbox.accept(next);
      expect(inbox.close(reason)).toEqual([first, next]);
      expect(inbox.delivered()).toEqual([]);
      expect(inbox.confirmStep()).toEqual([]);
      expect(inbox.accept(next)).toBe('closed');
      expect(inbox.takeForStep()).toBeNull();
      expect(inbox.takeForNextTurn()).toBeNull();
      expect(inbox.close(reason)).toEqual([]);
    },
  );

  it('leaves a taken command unread after a crash before confirmation', () => {
    const crashed = new SteeringInbox();
    crashed.accept(first);
    expect(crashed.takeForStep()?.items).toEqual([first]);
    expect(crashed.delivered()).toEqual([]);
    // The host still owns the unconfirmed TURN-1 claim and supplies it again.
    const recovered = new SteeringInbox();
    recovered.accept(first);
    expect(recovered.takeForStep()?.items).toEqual([first]);
    expect(recovered.confirmStep()).toEqual(['first']);
  });

  it('confirms only the taken batch while later input waits for a separate step', () => {
    const inbox = new SteeringInbox();
    inbox.accept(first);
    inbox.takeForStep();
    inbox.accept(next);
    expect(inbox.takeForNextTurn()).toBeNull();
    expect(inbox.confirmStep()).toEqual(['first']);
    expect(inbox.takeForStep()?.items).toEqual([next]);
    expect(inbox.close('end')).toEqual([next]);
    expect(inbox.delivered()).toEqual(['first']);
  });

  it('returns raw fallback input and targets the newest message of the newest command', () => {
    const inbox = new SteeringInbox();
    inbox.accept(first);
    inbox.accept(next);
    expect(inbox.takeForNextTurn()).toEqual({
      items: [first, next],
      followupReplyTarget: { messageId: 'message-3', providerRef: 'native-3' },
    });
    expect(inbox.delivered()).toEqual([]);
    expect(inbox.takeForNextTurn()).toBeNull();
    expect(inbox.confirmStep()).toEqual(['first', 'next']);
    expect(inbox.close('end')).toEqual([]);
  });
});
