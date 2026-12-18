import {
  DeleteObjectsCommand,
  ListObjectVersionsCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';
import { S3BrowserProfileArtifactStore } from '@core/adapters/artifacts/browser-profiles/s3-browser-profile-artifact-store.js';
import { S3SkillArtifactStore } from '@core/adapters/artifacts/skills/s3-skill-artifact-store.js';

// Test audit: new; closest s3-skill-artifact-store's content layout test proves
// reads and writes, not permanent removal from a versioned bucket. A delete
// marker alone leaves secret bytes retrievable; missing pagination leaves older
// versions. This guards the independent S3 protocol contract, using only its
// external client boundary, with no production-only testing seam.
class VersionedBucket {
  readonly objects: Array<{ Key: string; VersionId: string; marker: boolean }> =
    [];
  denyDelete = false;
  async send(command: unknown) {
    if (command instanceof ListObjectVersionsCommand) {
      const { Prefix, VersionIdMarker } = command.input;
      const remaining = this.objects.filter(
        (o) =>
          o.Key.startsWith(Prefix!) &&
          (!VersionIdMarker || o.VersionId > VersionIdMarker),
      );
      const page = remaining.slice(0, 1000);
      const last = page.at(-1);
      return {
        Versions: page.filter((o) => !o.marker),
        DeleteMarkers: page.filter((o) => o.marker),
        IsTruncated: remaining.length > page.length,
        NextKeyMarker: last?.Key,
        NextVersionIdMarker: last?.VersionId,
      };
    }
    if (command instanceof DeleteObjectsCommand) {
      const objects = command.input.Delete!.Objects!;
      if (objects.length > 1000)
        throw new Error('S3 permits at most 1000 objects');
      if (this.denyDelete) return { Errors: [{ Code: 'AccessDenied' }] };
      for (const object of objects) {
        const i = this.objects.findIndex(
          (o) => o.Key === object.Key && o.VersionId === object.VersionId,
        );
        if (i !== -1) this.objects.splice(i, 1);
      }
      return {};
    }
    throw new Error('Unsupported S3 command');
  }
}
const cases = [
  {
    name: 'saved logins',
    prefix: 'browser-profiles/c-sales-123456789abc/',
    remove: (client: S3Client) =>
      new S3BrowserProfileArtifactStore(client, 'bucket').deleteBrowserProfile(
        'c-sales-123456789abc',
      ),
  },
  {
    name: 'private skills',
    prefix: 'apps/app%3Aone/skills/skill%3Aprivate/',
    remove: (client: S3Client) =>
      new S3SkillArtifactStore(client, 'bucket').deleteSkillArtifacts(
        'app:one',
        'skill:private',
      ),
  },
];
describe.each(cases)('$name permanent S3 removal', ({ prefix, remove }) => {
  it('removes every stored version and delete marker across pages and preserves other packages', async () => {
    const bucket = new VersionedBucket();
    for (let i = 0; i < 1003; i++)
      bucket.objects.push({
        Key: `${prefix}cookies`,
        VersionId: String(i).padStart(4, '0'),
        marker: i === 1002,
      });
    const other = {
      Key: `${prefix.slice(0, -1)}-other/cookies`,
      VersionId: '0000',
      marker: false,
    };
    bucket.objects.push(other);
    await remove(bucket as unknown as S3Client);
    expect(bucket.objects).toEqual([other]);
    await remove(bucket as unknown as S3Client);
    expect(bucket.objects).toEqual([other]);
  });
  it('reports an S3 object deletion failure instead of claiming the secrets were removed', async () => {
    const bucket = new VersionedBucket();
    bucket.objects.push({
      Key: `${prefix}cookies`,
      VersionId: '0001',
      marker: false,
    });
    bucket.denyDelete = true;
    await expect(remove(bucket as unknown as S3Client)).rejects.toThrow(
      'Could not remove',
    );
    expect(bucket.objects).toHaveLength(1);
  });
});
