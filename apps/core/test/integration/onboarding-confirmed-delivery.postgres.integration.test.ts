import { describe, expect, it, vi, afterEach } from 'vitest';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import {
  APP,
  onboardingVerificationFixture,
} from '../harness/onboarding-verification.js';

// Owner proof for onboarding-confirmed-delivery-expiry.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Slack verification confirmed delivery',
  () => {
    const fixture = onboardingVerificationFixture();
    afterEach(() => vi.useRealTimers());

    it.each([
      { deliveryStatus: 'sent' as const, offset: -1, expected: 'satisfied' },
      { deliveryStatus: 'sent' as const, offset: 0, expected: 'expired' },
      { deliveryStatus: 'sent' as const, offset: 1, expected: 'expired' },
      { deliveryStatus: 'sent' as const, offset: null, expected: 'expired' },
      { deliveryStatus: 'pending' as const, offset: -1, expected: 'expired' },
      { deliveryStatus: 'failed' as const, offset: -1, expected: 'expired' },
    ])(
      'uses confirmed delivery at expiry: $deliveryStatus / $offset',
      async ({ deliveryStatus, offset, expected }) => {
        const {
          query,
          challenge,
          inbound,
          runForMessage,
          outbound,
          verification,
          setup,
          setupRepository,
          context,
        } = fixture;
        const issued = await challenge();
        const received = await inbound({
          id: 'verification-input',
          content: issued.challenge,
        });
        const runId = await runForMessage(received.id);
        const consumed = await query(
          'SELECT consumed_at FROM live_admission_work_items WHERE message_id = $1',
          [received.id],
        );
        const queuedAt = Date.parse(consumed.rows[0].consumed_at) + 1000;
        const expiresAt = queuedAt + 60_000;
        await query(
          'UPDATE onboarding_verifications SET expires_at = $1 WHERE id = $2',
          [new Date(expiresAt).toISOString(), issued.verificationId],
        );
        const deliveredAt =
          offset === null ? null : new Date(expiresAt + offset).toISOString();
        const reply = {
          id: 'verification-output',
          content: 'Ready to help.',
          runId,
          timestamp: new Date(queuedAt).toISOString(),
        };
        await outbound({
          ...reply,
          deliveredAt: null,
          deliveryStatus: 'pending',
        });
        expect(
          await verification.get({ appId: APP, setupId: setup.id }),
        ).toMatchObject({ status: 'inbound_received', satisfiedAt: null });
        // The durable receipt updates the existing queued row; creation time stays unchanged.
        await outbound({ ...reply, deliveredAt, deliveryStatus });
        if (expected !== 'satisfied') {
          expect(
            await verification.get({ appId: APP, setupId: setup.id }),
          ).toMatchObject({ status: 'inbound_received', satisfiedAt: null });
          await expect(
            verification.project(context('pending-project'), {
              setupId: setup.id,
              expectedVersion: setup.version,
              verificationId: issued.verificationId,
            }),
          ).rejects.toMatchObject({ code: 'CHALLENGE_MISMATCH' });
        }
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(expiresAt + 2000);
        expect(
          await verification.get({ appId: APP, setupId: setup.id }),
        ).toMatchObject({
          status: expected,
          satisfiedAt: expected === 'satisfied' ? deliveredAt : null,
        });
        if (expected === 'satisfied') {
          await verification.project(context('confirmed-project'), {
            setupId: setup.id,
            expectedVersion: setup.version,
            verificationId: issued.verificationId,
          });
          expect(
            (await setupRepository.getByAppId(APP))?.completedAt,
          ).not.toBeNull();
        } else {
          await expect(
            verification.project(context('expired-project'), {
              setupId: setup.id,
              expectedVersion: setup.version,
              verificationId: issued.verificationId,
            }),
          ).rejects.toMatchObject({ code: 'CHALLENGE_EXPIRED' });
          expect(
            (await setupRepository.getByAppId(APP))?.completedAt,
          ).toBeNull();
        }
      },
    );
    it('keeps reply ordering fences after later delivery confirmation', async () => {
      const {
        challenge,
        inbound,
        runForMessage,
        outbound,
        query,
        verification,
        setup,
        context,
      } = fixture;
      const issued = await challenge();
      const received = await inbound({
        id: 'ordering-input',
        content: issued.challenge,
      });
      const runId = await runForMessage(received.id);
      const inboundAt = Date.parse(received.timestamp);
      const consumedAt = inboundAt + 1000;
      await query(
        'UPDATE live_admission_work_items SET consumed_at = $1 WHERE message_id = $2',
        [new Date(consumedAt).toISOString(), received.id],
      );
      for (const [index, createdAt] of [
        inboundAt - 1,
        consumedAt - 1,
      ].entries()) {
        await outbound({
          id: `ordering-output-${index}`,
          content: 'Ready to help.',
          runId,
          timestamp: new Date(createdAt).toISOString(),
          deliveredAt: new Date(consumedAt + 1000).toISOString(),
        });
      }
      expect(
        await verification.get({ appId: APP, setupId: setup.id }),
      ).toMatchObject({ status: 'inbound_received', satisfiedAt: null });
      await expect(
        verification.project(context('ordering-project'), {
          setupId: setup.id,
          expectedVersion: setup.version,
          verificationId: issued.verificationId,
        }),
      ).rejects.toMatchObject({ code: 'OUTBOUND_BEFORE_INBOUND' });
    });
  },
);
