import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';
import { useEffect } from 'react';

import { PageContainer } from '../../../ui/compositions/page-container';
import { PageHeader } from '../../../ui/compositions/page-header';
import { buttonVariants } from '../../../ui/primitives/button';
import { roleDirectoryQuery } from '../agents-queries';
import { RolesLibrary } from '../components/roles-library';

export function RoleLibraryRoute() {
  const search = useSearch({ from: '/roles' });
  const navigate = useNavigate({ from: '/roles' });
  const builtIns = useQuery(
    roleDirectoryQuery({ page: 1, pageSize: 25, search: '', kind: 'built-in' }),
  );
  const customRoles = useQuery(
    roleDirectoryQuery({
      page: search.page,
      pageSize: search.pageSize,
      search: search.q,
      kind: 'custom',
    }),
  );

  const total =
    customRoles.isSuccess && !customRoles.isFetching
      ? customRoles.data.total
      : undefined;
  useEffect(() => {
    if (total === undefined) return;
    const lastPage = Math.max(1, Math.ceil(total / search.pageSize));
    if (search.page > lastPage) {
      void navigate({ search: { ...search, page: lastPage }, replace: true });
    }
  }, [navigate, search, total]);

  return (
    <PageContainer>
      <Link
        className={buttonVariants({ variant: 'outline', className: 'w-fit' })}
        to="/agents"
      >
        <ArrowLeft size={16} aria-hidden="true" />
        Back to directory
      </Link>
      <PageHeader
        eyebrow="Administration"
        title="Role library"
        description="Reusable instruction templates for AI employees."
      />
      <RolesLibrary
        builtIns={builtIns}
        customRoles={customRoles}
        page={search.page}
        pageSize={search.pageSize}
        search={search.q}
        onSearchChange={(q) =>
          void navigate({ search: { ...search, q, page: 1 } })
        }
        onPageChange={(page) => void navigate({ search: { ...search, page } })}
        onPageSizeChange={(pageSize) =>
          void navigate({ search: { ...search, page: 1, pageSize } })
        }
      />
    </PageContainer>
  );
}
