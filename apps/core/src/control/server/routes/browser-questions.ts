import type { IncomingMessage, ServerResponse } from 'node:http';

import { z } from 'zod';

import { getWorkerCoordinationRepository } from '../../../adapters/storage/postgres/runtime-store.js';
import type { ConsoleRole } from '../../../application/auth/auth-foundations.js';
import { finishDurableQuestionInteraction } from '../../../application/interactions/durable-interaction-handler.js';
import { readQuestionRecoveryEnvelope } from '../../../application/interactions/pending-interaction-question-recovery.js';
import { questionSelectionsFromPayload } from '../../../application/interactions/pending-interaction-question-selections.js';
import type { PendingInteraction } from '../../../domain/ports/worker-coordination.js';
import { nowMs, toIso } from '../../../shared/time/datetime.js';
import { isCanonicalBrowserOrigin } from '../browser-auth-boundary.js';
import { browserRoleAllowsScope } from '../browser-scope-policy.js';
import { readJson, sendError, sendJson } from '../http.js';
import {
  activeSession,
  requireBrowserMutationSession,
} from './browser-auth.js';

const questionsPath = '/ui/api/questions';
const answerPath = /^\/ui\/api\/questions\/([^/]+)\/answer$/;

export function isBrowserQuestionPath(pathname: string) {
  return pathname === questionsPath || answerPath.test(pathname);
}

export const questionAnswerSchema = z.strictObject({
  sourceAgentFolder: z.string().min(1),
  selections: z.array(
    z.strictObject({
      questionIndex: z.int().nonnegative(),
      optionIndexes: z.array(z.int().nonnegative()).min(1),
    }),
  ),
});

function recoverQuestion(row: PendingInteraction) {
  if (row.kind !== 'question' || !row.sourceAgentFolder || !row.requestId)
    return null;
  const envelope = readQuestionRecoveryEnvelope(
    row.payload.questionRecoveryEnvelope,
  );
  if (!envelope) return null;
  const { request, completedQuestionIndexes, answers } = envelope;
  if (
    request.requestId !== row.requestId ||
    request.sourceAgentFolder !== row.sourceAgentFolder ||
    (request.appId && request.appId !== row.appId) ||
    (request.expiresAt && Date.parse(request.expiresAt) <= nowMs()) ||
    !request.questions.length
  )
    return null;

  const selections = questionSelectionsFromPayload(row.payload);
  const questions = request.questions.map(
    ({ question, multiSelect, options }, index) => {
      const selected = [...(selections.get(index) ?? [])];
      // Channel callbacks can store completed selections before writing answer text.
      let answer: string | string[] | undefined;
      if (completedQuestionIndexes.includes(index)) {
        const labels = selected.map((i) => options[i].label);
        answer =
          answers && Object.hasOwn(answers, question)
            ? answers[question]
            : multiSelect
              ? labels
              : (labels[0] ?? '');
      }
      return {
        question,
        multiSelect,
        options: options.map(({ label, description }) => ({
          label,
          description,
        })),
        selected,
        answer,
      };
    },
  );
  return {
    request: { ...request, appId: row.appId },
    view: {
      id: row.id,
      requestId: row.requestId,
      sourceAgentFolder: row.sourceAgentFolder,
      createdAt: toIso(row.createdAt),
      questions,
    },
  };
}

function collectAnswers(
  { view: { questions } }: NonNullable<ReturnType<typeof recoverQuestion>>,
  selections: z.infer<typeof questionAnswerSchema>['selections'],
) {
  const choices = new Map(
    selections.map(({ questionIndex, optionIndexes }) => [
      questionIndex,
      optionIndexes,
    ]),
  );
  if (choices.size !== selections.length) return null;
  const answers = new Map<string, string | string[]>();
  for (const [index, item] of questions.entries()) {
    if (item.answer !== undefined) {
      answers.set(item.question, item.answer);
      continue;
    }
    const indexes = choices.get(index);
    if (
      !indexes ||
      (!item.multiSelect && indexes.length !== 1) ||
      new Set(indexes).size !== indexes.length ||
      indexes.some((i) => i >= item.options.length)
    )
      return null;
    const labels = indexes.map((i) => item.options[i].label);
    answers.set(item.question, item.multiSelect ? labels : labels[0]);
    choices.delete(index);
  }
  return choices.size ? null : Object.fromEntries(answers);
}

export async function handleBrowserQuestionRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  settings: {
    authentication: { mode: 'local' | 'hosted'; canonicalOrigin: string };
  },
): Promise<boolean> {
  if (!isBrowserQuestionPath(pathname)) return false;
  const match = answerPath.exec(pathname);
  const method = match ? 'POST' : 'GET';
  if (req.method !== method) {
    res.setHeader('Allow', method);
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    return true;
  }
  const { mode, canonicalOrigin } = settings.authentication;
  const session = match
    ? await requireBrowserMutationSession({
        req,
        res,
        mode,
        originIsValid: isCanonicalBrowserOrigin(req, canonicalOrigin),
      })
    : await activeSession(req, mode);
  if (!session) {
    if (!match) sendError(res, 401, 'UNAUTHORIZED', 'Sign in is required.');
    return true;
  }
  if (
    !browserRoleAllowsScope(
      session.role as ConsoleRole,
      match ? 'sessions:write' : 'sessions:read',
    )
  ) {
    sendError(
      res,
      403,
      'FORBIDDEN',
      'Only administrators can answer questions.',
    );
    return true;
  }
  const repository = getWorkerCoordinationRepository();
  const { appId, role } = session;
  if (!match) {
    const rows = await repository.listPendingInteractions({ appId });
    const questions = rows.flatMap((row) => recoverQuestion(row)?.view ?? []);
    sendJson(res, 200, { role, questions });
    return true;
  }

  const parsed = questionAnswerSchema.safeParse(await readJson(req));
  if (!parsed.success) {
    sendError(res, 400, 'INVALID_REQUEST', 'Check your choices and try again.');
    return true;
  }
  const { sourceAgentFolder, selections } = parsed.data;
  const requestId = decodeURIComponent(match[1]);
  const row = await repository.findPendingInteractionByRequest({
    appId,
    kind: 'question',
    requestId,
    sourceAgentFolder,
  });
  const pending = row && recoverQuestion(row);
  if (pending) {
    const answers = collectAnswers(pending, selections);
    if (!answers) {
      sendError(
        res,
        400,
        'INVALID_REQUEST',
        'Choose an answer for each open question and try again.',
      );
      return true;
    }
    const resolved = await finishDurableQuestionInteraction({
      request: pending.request,
      sourceAgentFolder,
      response: { requestId, answers, answeredBy: `browser:${session.userId}` },
    });
    if (resolved) {
      sendJson(res, 200, { resolved });
      return true;
    }
  }
  sendError(
    res,
    409,
    'CONFLICT',
    'Could not save this answer. Check the waiting list and try again.',
  );
  return true;
}
