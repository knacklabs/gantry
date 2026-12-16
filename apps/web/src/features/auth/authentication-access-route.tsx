import { useEffect, useRef, useState } from 'react';

import { PageContainer } from '../../ui/compositions/page-container';
import { PageHeader } from '../../ui/compositions/page-header';
import { PageState } from '../../ui/compositions/page-state';
import { TableFrame } from '../../ui/compositions/table-frame';
import { TablePager } from '../../ui/compositions/table-pager';
import { useLocalTablePage } from '../../ui/compositions/use-local-table-page';
import { Button } from '../../ui/primitives/button';
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../ui/primitives/card';
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '../../ui/primitives/tabs';
import {
  HostedAuthenticationPanels,
  LocalAuthorizationPanel,
} from './authentication-access-panels';
import type {
  AccessGrant,
  BrowserSession,
  CandidateForm,
  Invitation,
} from './authentication-access-types';
import { BrowserSessionList } from './browser-session-list';
import { useAuthenticationAccessActions } from './use-authentication-access-actions';

export function AuthenticationAccessRoute() {
  const [accessState, setAccessState] = useState<
    'loading' | 'administrator' | 'viewer' | 'unavailable'
  >('loading');
  const [mode, setMode] = useState<'local' | 'hosted'>('local');
  const [authorizationUrl, setAuthorizationUrl] = useState<string>();
  const [error, setError] = useState<string>();
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'administrator' | 'viewer'>(
    'viewer',
  );
  const [invitationUrl, setInvitationUrl] = useState<string>();
  const [receipt, setReceipt] = useState<string>();
  const [configurationMessage, setConfigurationMessage] = useState<string>();
  const [grants, setGrants] = useState<AccessGrant[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [sessions, setSessions] = useState<BrowserSession[]>([]);
  const [currentSessionId, setCurrentSessionId] = useState<string>();
  const [reauthenticationRequired, setReauthenticationRequired] =
    useState(false);
  const [candidate, setCandidate] = useState<CandidateForm>({
    issuer: '',
    clientId: '',
    clientSecretRef: '',
    companyDomain: '',
    providerLabel: 'Google',
  });
  const receiptRef = useRef<HTMLParagraphElement>(null);

  const reloadAccessData = async (viewer = false) => {
    const [grantsResponse, invitationsResponse, sessionsResponse] =
      await Promise.all([
        viewer
          ? undefined
          : fetch('/ui/api/auth/access', { credentials: 'same-origin' }).catch(
              () => undefined,
            ),
        viewer
          ? undefined
          : fetch('/ui/api/auth/invitations', {
              credentials: 'same-origin',
            }).catch(() => undefined),
        fetch('/ui/api/auth/sessions', { credentials: 'same-origin' }).catch(
          () => undefined,
        ),
      ]);
    if (sessionsResponse?.ok) {
      const body = await sessionsResponse.json();
      if (Array.isArray(body.sessions)) setSessions(body.sessions);
      if (typeof body.currentSessionId === 'string')
        setCurrentSessionId(body.currentSessionId);
    }
    if (viewer) return;
    const access = grantsResponse?.ok ? await grantsResponse.json() : undefined;
    const pending = invitationsResponse?.ok
      ? await invitationsResponse.json()
      : undefined;
    if (
      !Array.isArray(access?.grants) ||
      !Array.isArray(pending?.invitations)
    ) {
      throw new Error('Console access could not be loaded.');
    }
    setGrants(access.grants);
    setInvitations(pending.invitations);
  };

  useEffect(() => {
    void fetch('/ui/api/auth/config', { credentials: 'same-origin' })
      .then(async (response) => {
        if (response.status === 403) {
          await reloadAccessData(true);
          setAccessState('viewer');
          return;
        }
        if (!response.ok) {
          setAccessState('unavailable');
          return;
        }
        const body = await response.json();
        if (body.mode === 'local' || body.mode === 'hosted') setMode(body.mode);
        await reloadAccessData();
        setAccessState('administrator');
      })
      .catch(() => setAccessState('unavailable'));
  }, []);

  useEffect(() => {
    const search = new URLSearchParams(window.location.search);
    if (search.has('configuration-tested')) {
      setConfigurationMessage(
        'Sign-in configuration verified. Activate it for this deployment?',
      );
    }
    if (search.has('configuration-test-failed')) {
      setError(
        'Sign-in configuration could not be verified. The active configuration was not changed.',
      );
    }
  }, []);

  const showReceipt = (message: string) => {
    setReceipt(message);
    window.requestAnimationFrame(() => receiptRef.current?.focus());
  };
  const actions = useAuthenticationAccessActions({
    candidate,
    inviteEmail,
    inviteRole,
    reloadAccessData: () =>
      reloadAccessData(accessState === 'viewer').catch(() => {
        setError(
          'Console access could not be refreshed. Reload the page to see the latest changes.',
        );
      }),
    setAuthorizationUrl,
    setConfigurationMessage,
    setError,
    setInvitationUrl,
    setReauthenticationRequired,
    setReceipt,
    showReceipt,
  });

  const content =
    accessState === 'administrator' ? (
      <Tabs
        value={mode}
        onValueChange={(value) => setMode(value as typeof mode)}
      >
        <TabsList aria-label="Authentication mode">
          <TabsTrigger value="local">Local</TabsTrigger>
          <TabsTrigger value="hosted">Hosted</TabsTrigger>
        </TabsList>
        <TabsContent className="mt-5" value="local">
          <LocalAuthorizationPanel
            authorizationUrl={authorizationUrl}
            onAuthorize={() => void actions.authorizeBrowser()}
          />
        </TabsContent>
        <TabsContent className="mt-5" value="hosted">
          <HostedAuthenticationPanels
            candidate={candidate}
            configurationMessage={configurationMessage}
            currentSessionId={currentSessionId}
            grants={grants}
            invitationUrl={invitationUrl}
            invitations={invitations}
            inviteEmail={inviteEmail}
            inviteRole={inviteRole}
            onCandidateChange={(key, value) =>
              setCandidate((current) => ({ ...current, [key]: value }))
            }
            onConfigure={(action) => void actions.configureOidc(action)}
            onCreateInvitation={() => void actions.createInvitation()}
            onInviteEmailChange={setInviteEmail}
            onInviteRoleChange={setInviteRole}
            onRevokeInvitation={(id) => void actions.revokeInvitation(id)}
            onRevokeSession={(id) => void actions.revokeSession(id)}
            onSaveCandidate={() => void actions.saveCandidate()}
            onUpdateAccess={(id, change) =>
              void actions.updateAccess(id, change)
            }
            sessions={sessions}
          />
        </TabsContent>
      </Tabs>
    ) : (
      <UnavailableAccessPanel
        accessState={accessState}
        currentSessionId={currentSessionId}
        onRevoke={(id) => void actions.revokeSession(id)}
        sessions={sessions}
      />
    );

  return (
    <PageContainer role="region" aria-labelledby="authentication-access-title">
      <PageHeader
        eyebrow="Settings"
        id="authentication-access-title"
        title="Authentication & Access"
      />
      <div className="min-w-0 max-w-[960px]">
        {content}
        {error ? (
          <p className="mt-4 text-sm text-danger" role="alert">
            {error}
          </p>
        ) : null}
        {receipt ? (
          <p className="mt-4 text-sm text-text" ref={receiptRef} tabIndex={-1}>
            {receipt}
          </p>
        ) : null}
        {reauthenticationRequired ? (
          <Button
            className="mt-4"
            onClick={() => window.location.assign('/ui/auth/reauthenticate')}
            variant="outline"
          >
            Sign in again
          </Button>
        ) : null}
      </div>
    </PageContainer>
  );
}

function UnavailableAccessPanel({
  accessState,
  currentSessionId,
  onRevoke,
  sessions,
}: {
  accessState: 'loading' | 'viewer' | 'unavailable';
  currentSessionId?: string;
  onRevoke: (id: string) => void;
  sessions: BrowserSession[];
}) {
  const { frame, pager } = useLocalTablePage('Console access', undefined);
  if (accessState === 'loading') {
    return (
      <TableFrame {...frame} pager={<TablePager {...pager} />}>
        <PageState kind="loading" title="Loading Console access" />
      </TableFrame>
    );
  }
  const message =
    accessState === 'viewer'
      ? 'Viewer access is read-only. Ask an Administrator to change Authentication & Access settings.'
      : 'Authentication & Access is unavailable right now. Try again shortly.';
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Console access</CardTitle>
          <CardDescription>{message}</CardDescription>
          {accessState === 'unavailable' && (
            <Button onClick={() => window.location.reload()}>Retry</Button>
          )}
        </CardHeader>
      </Card>
      {accessState === 'viewer' ? (
        <div className="mt-4">
          <BrowserSessionList
            currentSessionId={currentSessionId}
            onRevoke={onRevoke}
            sessions={sessions}
          />
        </div>
      ) : null}
    </>
  );
}
