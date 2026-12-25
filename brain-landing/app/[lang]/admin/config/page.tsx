import { ConfigPanel } from '../../../../components/admin/ConfigPanel'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function ConfigPage() {
  await access.page('compliance')
  return <ConfigPanel />
}
