import { PredicateRegistry } from '../../../../components/admin/PredicateRegistry'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function PredicatesPage() {
  await access.page('ops')
  return <PredicateRegistry />
}
