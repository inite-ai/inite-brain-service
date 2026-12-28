import { ReindexConsole } from '../../../../components/admin/ReindexConsole'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function ReindexPage() {
  await access.page('dev')
  return <ReindexConsole />
}
