import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect } from 'react';

import { BackLink } from '../../../ui/compositions/back-link';
import { PageContainer } from '../../../ui/compositions/page-container';
import { PageHeader } from '../../../ui/compositions/page-header';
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
      <BackLink to="/agents">Roster</BackLink>
      <PageHeader
        title="Role library"
        description="Reusable instructions for new employees."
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
