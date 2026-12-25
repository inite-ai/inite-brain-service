import { ForgottenPanel } from '../../../../components/admin/ForgottenPanel'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function ForgottenPage() {
  await access.page('compliance')
  return <ForgottenPanel />
}
