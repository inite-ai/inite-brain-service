import { Suspense } from 'react'
import { KeyLens } from '../../../../components/admin/policies/KeyLens'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function KeyLensPage() {
  await access.page('policies')
  return (
    <Suspense>
      <KeyLens />
    </Suspense>
  )
}
