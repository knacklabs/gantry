import type { IncomingMessage, ServerResponse } from 'node:http';

import type { ConsoleRole } from '../../../application/auth/auth-foundations.js';
import { ApplicationError } from '../../../application/common/application-error.js';
import type { Job } from '../../../domain/job-types.js';
import { browserRoleAllowsScope } from '../browser-scope-policy.js';
import type { ControlRouteContext } from '../handler-context.js';
import { sendError, sendJson } from '../http.js';
import { activeSession } from './browser-auth.js';

const jobsPath = '/ui/api/jobs';
const detailPath = /^\/ui\/api\/jobs\/([^/]+)$/;

export function isBrowserJobPath(pathname: string) {
  return pathname === jobsPath || detailPath.test(pathname);
}

function jobView({
  id,
  name,
  schedule_type,
  schedule_value,
  status,
  next_run,
}: Job) {
  return { id, name, schedule_type, schedule_value, status, next_run };
}

export async function handleBrowserJobRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlRouteContext,
  pathname: string,
  settings: { authentication: { mode: 'local' | 'hosted' } },
): Promise<boolean> {
  const match = detailPath.exec(pathname);
  if (pathname !== jobsPath && !match) return false;
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    return true;
  }
  const session = await activeSession(req, settings.authentication.mode);
  if (!session) {
    sendError(res, 401, 'UNAUTHORIZED', 'Sign in is required.');
    return true;
  }
  if (!browserRoleAllowsScope(session.role as ConsoleRole, 'jobs:read')) {
    sendError(res, 403, 'FORBIDDEN', 'You do not have access to jobs.');
    return true;
  }

  const { appId } = session;
  if (!match) {
    const { jobs } = await ctx.jobManagement.listJobs({ appId, limit: 500 });
    sendJson(res, 200, { jobs: jobs.map(jobView) });
    return true;
  }

  let jobId: string;
  try {
    jobId = decodeURIComponent(match[1]);
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
    sendError(res, 400, 'INVALID_REQUEST', 'Invalid job link.');
    return true;
  }
  try {
    const { job } = await ctx.jobManagement.getJob({ appId, jobId });
    if (job) {
      const { runs } = await ctx.jobManagement.listJobRuns({ appId, jobId });
      sendJson(res, 200, {
        job: jobView(job),
        runs: runs.map(
          ({
            run_id,
            started_at,
            ended_at,
            status,
            result_summary,
            error_summary,
          }) => ({
            run_id,
            started_at,
            ended_at,
            status,
            result_summary,
            error_summary,
          }),
        ),
      });
      return true;
    }
  } catch (error) {
    if (!(error instanceof ApplicationError && error.code === 'FORBIDDEN'))
      throw error;
  }
  sendError(res, 404, 'JOB_NOT_FOUND', 'Job not found.');
  return true;
}
