import { DecisionsFeed } from '../../../../components/admin/policies/DecisionsFeed'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function DecisionsPage() {
  await access.page('policies')
  return <DecisionsFeed />
}
