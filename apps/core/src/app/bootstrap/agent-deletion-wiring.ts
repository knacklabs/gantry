import fs from 'node:fs/promises';
import path from 'node:path';
import type { EmployeeStoredData } from '../../application/control-plane/control-plane-storage-model.js';
import type { FileArtifactStore } from '../../domain/ports/file-artifact-store.js';
import type { SkillArtifactStore } from '../../domain/ports/skill-artifact-store.js';
import type { BrowserProfileArtifactStore } from '../../domain/ports/browser-profile-artifact-store.js';
import { resolveWorkspaceFolderPath } from '../../platform/workspace-folder.js';
import { getProfile } from '../../runtime/browser-profiles.js';
import { createProviderAttachmentReclaimer } from './attachment-resolver-wiring.js';
/** Shared by employee deletion and permanent deletion of archived attachments. */
export async function removeEmployeeStoredData(
  refs: EmployeeStoredData,
  storage: {
    fileArtifacts: FileArtifactStore;
    skillArtifacts: SkillArtifactStore;
  },
  browserStore: () => BrowserProfileArtifactStore,
  dataDir: string,
): Promise<string[]> {
  const failed: string[] = [];
  const remove = async (label: string, action: () => Promise<unknown>) => {
    try {
      await action();
    } catch {
      failed.push(label);
    }
  };
  for (const ref of refs.fileRefs ?? [])
    await remove(`File ${ref}`, () => storage.fileArtifacts.removeBytes(ref));
  for (const name of refs.browserProfiles ?? []) {
    await remove(`Saved browser login ${name}`, () =>
      browserStore().deleteBrowserProfile(name),
    );
    await remove(`Local browser login ${name}`, async () => {
      const profile = getProfile(name);
      if (profile) await fs.rm(profile.dir, { recursive: true, force: true });
    });
  }
  for (const id of refs.skillIds ?? [])
    await remove(`Private skill ${id}`, () =>
      storage.skillArtifacts.deleteSkillArtifacts(refs.appId, id),
    );
  const reclaim = createProviderAttachmentReclaimer({
    materializationRoot: path.join(dataDir, 'provider-attachments'),
    workspaceRoots: () => [],
  });
  for (const attachment of refs.attachmentRefs ?? []) {
    await remove(`Attachment ${attachment.storageRef}`, async () => {
      if (!attachment.storageRef.startsWith('attachments/'))
        return reclaim(attachment.storageRef);
      const workspace = resolveWorkspaceFolderPath(attachment.workspaceFolder);
      const target = path.resolve(workspace, attachment.storageRef);
      if (!target.startsWith(`${workspace}${path.sep}`))
        throw new Error('Invalid attachment path.');
      try {
        const parent = await fs.realpath(path.dirname(target));
        const root = await fs.realpath(workspace);
        if (!parent.startsWith(`${root}${path.sep}`))
          throw new Error('Attachment path leaves its workspace.');
        await fs.rm(path.join(parent, path.basename(target)), { force: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    });
  }
  return failed;
}
