import type { Dispatch, SetStateAction } from 'react';
import { browserCsrfHeader, browserFetch } from '../../lib/auth/browser-auth';
import { linkAction, notify } from '../../ui/compositions/notify';
import type { AccessGrant, CandidateForm } from './authentication-access-types';

type ActionsOptions = {
  candidate: CandidateForm;
  inviteEmail: string;
  inviteRole: 'administrator' | 'viewer';
  reloadAccessData: () => Promise<void>;
  setAuthorizationUrl: Dispatch<SetStateAction<string | undefined>>;
  setConfigurationMessage: Dispatch<SetStateAction<string | undefined>>;
  setInvitationUrl: Dispatch<SetStateAction<string | undefined>>;
};

type Body = {
  message?: string;
  authorizationUrl?: unknown;
  invitationUrl?: unknown;
  redirectUrl?: unknown;
  error?: { code?: string; message?: string };
};

export function useAuthenticationAccessActions(options: ActionsOptions) {
  const {
    candidate,
    inviteEmail,
    inviteRole,
    reloadAccessData,
    setAuthorizationUrl,
    setConfigurationMessage,
    setInvitationUrl,
  } = options;
  /** Sends one change. A failure shows as a toast and returns nothing. */
  const send = async (
    path: string,
    init: RequestInit,
    failure: string,
  ): Promise<Body | undefined> => {
    try {
      const response = await browserFetch(path, {
        credentials: 'same-origin',
        ...init,
        headers: {
          ...(init.body ? { 'content-type': 'application/json' } : {}),
          ...browserCsrfHeader(),
        },
      });
      const body = (await response.json().catch(() => ({}))) as Body;
      if (response.ok) return body;
      notify.error(body.error?.message ?? failure, {
        action:
          body.error?.code === 'REAUTHENTICATION_REQUIRED'
            ? linkAction('Sign in again', '/ui/auth/reauthenticate')
            : undefined,
      });
    } catch (error) {
      notify.failed(error, failure);
    }
    return undefined;
  };
  const authorizeBrowser = async () => {
    const failure = "Couldn't create the authorization link";
    const body = await send(
      '/ui/api/auth/local/authorize',
      { method: 'POST' },
      failure,
    );
    if (!body) return;
    if (typeof body.authorizationUrl !== 'string') return notify.error(failure);
    setAuthorizationUrl(body.authorizationUrl);
  };
  const createInvitation = async () => {
    const failure = "Couldn't create the invitation";
    const body = await send(
      '/ui/api/auth/invitations',
      {
        method: 'POST',
        body: JSON.stringify({ email: inviteEmail, role: inviteRole }),
      },
      failure,
    );
    if (!body) return;
    if (typeof body.invitationUrl !== 'string') return notify.error(failure);
    setInvitationUrl(body.invitationUrl);
    notify.success(body.message ?? 'Invitation created');
    await reloadAccessData();
  };
  const revokeInvitation = async (id: string) => {
    const body = await send(
      `/ui/api/auth/invitations/${id}`,
      { method: 'DELETE' },
      "Couldn't revoke the invitation",
    );
    if (!body) return;
    notify.success(body.message ?? 'Invitation revoked');
    await reloadAccessData();
  };
  const configureOidc = async (action: 'test' | 'activate') => {
    const body = await send(
      `/ui/api/auth/config/${action}`,
      { method: 'POST' },
      "Couldn't update the sign-in configuration",
    );
    if (!body) return;
    if (typeof body.redirectUrl === 'string')
      return window.location.assign(body.redirectUrl);
    setConfigurationMessage(body.message);
  };
  const saveCandidate = async () => {
    const body = await send(
      '/ui/api/auth/config/candidate',
      { method: 'PUT', body: JSON.stringify(candidate) },
      "Couldn't save the sign-in configuration",
    );
    if (body) setConfigurationMessage(body.message);
  };
  const updateAccess = async (
    id: string,
    change: Partial<Pick<AccessGrant, 'role' | 'status'>>,
  ) => {
    const body = await send(
      `/ui/api/auth/access/${id}`,
      { method: 'PATCH', body: JSON.stringify(change) },
      "Couldn't update Console access",
    );
    if (!body) return;
    notify.success(body.message ?? 'Access updated');
    await reloadAccessData();
  };
  const revokeSession = async (id: string) => {
    const body = await send(
      `/ui/api/auth/sessions/${id}/revoke`,
      { method: 'POST' },
      "Couldn't sign out that browser",
    );
    if (!body) return;
    notify.success(body.message ?? 'Browser session revoked');
    await reloadAccessData();
  };
  return {
    authorizeBrowser,
    configureOidc,
    createInvitation,
    revokeInvitation,
    revokeSession,
    saveCandidate,
    updateAccess,
  };
}
