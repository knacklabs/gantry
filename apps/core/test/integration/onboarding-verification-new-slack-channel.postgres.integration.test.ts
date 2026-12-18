import { describe, expect, it } from 'vitest';

import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import {
  APP,
  ACCOUNT,
  EXTERNAL_CONVERSATION,
  onboardingVerificationFixture,
} from '../harness/onboarding-verification.js';

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'onboarding verification for a channel created by assignment (Postgres)',
  () => {
    const fixture = onboardingVerificationFixture();

    it('is satisfied by the employee reply when assignment created the conversation', async () => {
      // The harness does not pre-create the conversation; assignment does.
      expect(fixture.setup.conversationId).toBe(
        `conversation:${ACCOUNT}:sl:${EXTERNAL_CONVERSATION}`,
      );
      const issued = await fixture.challenge();
      await fixture.validReply(issued.challenge, 'new-channel');
      expect(
        await fixture.verification.get({
          appId: APP,
          setupId: fixture.setup.id,
        }),
      ).toMatchObject({ status: 'satisfied' });
    });
  },
);
