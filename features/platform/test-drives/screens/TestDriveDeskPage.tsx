import { getTestDrives } from '../actions'
import { TestDriveDeskPageClient } from './TestDriveDeskPageClient'

export async function TestDriveDeskPage() {
  const response = await getTestDrives()

  return (
    <TestDriveDeskPageClient
      initial={response.success ? response.data : null}
      initialError={response.success ? null : response.error}
    />
  )
}

export default TestDriveDeskPage
