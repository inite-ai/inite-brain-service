import { MarketplacePanel } from '../../../../components/admin/MarketplacePanel'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function MarketplacePage() {
  await access.page('platform')
  return <MarketplacePanel />
}
