import { PolicySetsList } from '../../../../components/admin/policies/PolicySetsList'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function PoliciesPage() {
  await access.page('policies')
  return <PolicySetsList />
}
