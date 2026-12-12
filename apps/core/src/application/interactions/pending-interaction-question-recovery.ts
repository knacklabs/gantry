import type {
  PendingInteraction,
  TelegramQuestionBinding,
  TelegramQuestionEffect,
} from '../../domain/ports/worker-coordination.js';
import type { InboundQuestionReply } from '../../domain/ports/inbound-events.js';
import { nowMs } from '../../shared/time/datetime.js';

import type { QuestionRecoveryEnvelope } from '../../domain/types.js';
import { isStringOrNull } from './pending-interaction-permission-envelope.js';

export interface DurableQuestionCallback {
  providerAlias: string;
  scope: {
    appId: string;
    sourceAgentFolder: string;
    interactionId: string;
  };
  questionIndex: number;
}

export function readQuestionRecoveryEnvelope(
  value: unknown,
): QuestionRecoveryEnvelope | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const envelope = value as Partial<QuestionRecoveryEnvelope>;
  if (
    envelope.version !== 1 ||
    !isStringOrNull(envelope.targetJid) ||
    !isStringOrNull(envelope.threadId) ||
    !envelope.request ||
    typeof envelope.request.requestId !== 'string' ||
    typeof envelope.request.sourceAgentFolder !== 'string' ||
    !Array.isArray(envelope.request.questions) ||
    !Array.isArray(envelope.selections) ||
    !Array.isArray(envelope.completedQuestionIndexes) ||
    !envelope.completedQuestionIndexes.every(
      (index) => Number.isInteger(index) && index >= 0,
    )
  ) {
    return null;
  }
  const request = envelope.request;
  if (
    envelope.completedQuestionIndexes.some(
      (index) => index >= request.questions.length,
    ) ||
    envelope.selections.some(
      (selection) =>
        !selection ||
        !Number.isInteger(selection.questionIndex) ||
        selection.questionIndex < 0 ||
        selection.questionIndex >= request.questions.length ||
        !Array.isArray(selection.optionIndexes) ||
        selection.optionIndexes.some(
          (index) =>
            !Number.isInteger(index) ||
            index < 0 ||
            index >= request.questions[selection.questionIndex]!.options.length,
        ),
    )
  ) {
    return null;
  }
  return envelope as QuestionRecoveryEnvelope;
}

function bindings(payload: Record<string, unknown>): TelegramQuestionBinding[] {
  const entries = payload.telegramReplies;
  if (entries === undefined) return [];
  if (!Array.isArray(entries)) throw new Error('Invalid question bindings');
  return entries;
}

export function bindTelegramPrompt(
  payload: Record<string, unknown>,
  binding: TelegramQuestionBinding,
  requestId: string,
  sourceAgentFolder: string,
) {
  const envelope = readQuestionRecoveryEnvelope(
    payload.questionRecoveryEnvelope,
  );
  if (
    !envelope ||
    envelope.request.requestId !== requestId ||
    envelope.request.sourceAgentFolder !== sourceAgentFolder ||
    envelope.threadId !== binding.rawThreadId ||
    !envelope.request.questions[binding.questionIndex] ||
    (envelope.request.providerAccountId &&
      envelope.request.providerAccountId !== binding.providerAccountId) ||
    (envelope.targetJid?.startsWith('tg:') &&
      envelope.targetJid !== `tg:${binding.rawChannelId}`)
  )
    return null;
  const entries = bindings(payload);
  if (binding.promptMessageId === null) {
    if (envelope.completedQuestionIndexes.includes(binding.questionIndex))
      return null;
    entries.push(binding);
  } else {
    if (
      entries.some(
        (item) =>
          item.alias === binding.alias &&
          item.promptMessageId === binding.promptMessageId,
      )
    )
      return payload;
    const entry = entries.find(
      (item) =>
        item.alias === binding.alias &&
        item.interactionId === binding.interactionId &&
        item.promptMessageId === null,
    );
    if (!entry) return null;
    entry.promptMessageId = binding.promptMessageId;
  }
  return { ...payload, telegramReplies: entries };
}

export async function answerTelegramPrompt(
  row: PendingInteraction,
  reply: InboundQuestionReply,
  authorize: (folder: string) => Promise<boolean>,
) {
  const { payload, sourceAgentFolder, requestId } = row;
  const entries = bindings(payload).filter(
    (item) =>
      item.rawChannelId === reply.rawChannelId &&
      item.rawThreadId === reply.rawThreadId &&
      item.providerAccountId === reply.providerAccountId,
  );
  const binding =
    entries.find((item) => item.promptMessageId === reply.promptMessageId) ??
    entries.find(
      (item) =>
        item.promptMessageId === null && item.alias === reply.referenceAlias,
    );
  if (!binding || !requestId || !sourceAgentFolder)
    throw new Error('Invalid question identity');
  const effect: TelegramQuestionEffect = {
    binding,
    requestId,
    sourceAgentFolder,
  };
  if (
    !reply.promptAuthorIsBot ||
    (reply.referenceAlias !== null && reply.referenceAlias !== binding.alias)
  )
    return { payload, effect };
  binding.promptMessageId = reply.promptMessageId;
  if (
    row.status !== 'pending' ||
    binding.interactionId !== row.id ||
    Date.parse(row.expiresAt) <= nowMs()
  )
    return { payload, effect };
  const envelope = readQuestionRecoveryEnvelope(
    payload.questionRecoveryEnvelope,
  );
  const index = binding.questionIndex;
  const question = envelope?.request.questions[index];
  if (
    !envelope ||
    !question ||
    envelope.request.requestId !== requestId ||
    envelope.request.sourceAgentFolder !== sourceAgentFolder
  )
    throw new Error('Invalid question recovery data');
  if (
    (envelope.request.expiresAt &&
      Date.parse(envelope.request.expiresAt) <= nowMs()) ||
    envelope.completedQuestionIndexes.includes(index)
  )
    return { payload, effect };
  const answer = reply.answer.trim();
  if (!reply.actorId || !(await authorize(sourceAgentFolder)))
    effect.refusal = 'unauthorized';
  else if (!answer) effect.refusal = 'empty';
  else {
    const selected =
      envelope.selections.find((s) => s.questionIndex === index)
        ?.optionIndexes ?? [];
    effect.selected = question.multiSelect
      ? [...selected.map((i) => question.options[i].label), answer]
      : answer;
    const answers = {
      ...envelope.answers,
      [question.question]: effect.selected,
    };
    if (
      envelope.completedQuestionIndexes.length + 1 ===
      envelope.request.questions.length
    )
      effect.answers = answers;
    payload.questionRecoveryEnvelope = {
      ...envelope,
      completedQuestionIndexes: [...envelope.completedQuestionIndexes, index],
      answers,
    };
  }
  return { payload, effect };
}
