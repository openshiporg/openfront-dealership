import { getFixedOpsWorkspace, getServiceAppointments } from '../actions'
import { ServiceAdvisorPageClient } from './ServiceAdvisorPageClient'
import { getDealershipTimeZone } from '../../lib/dealershipTimeZone'

export async function ServiceAdvisorPage() {
  const [response, desk, timeZone] = await Promise.all([getFixedOpsWorkspace(), getServiceAppointments(), getDealershipTimeZone()])

  return (
    <ServiceAdvisorPageClient
      initialWorkspace={response.success ? response.data.fixedOpsWorkspace : null}
      initialError={response.success ? null : response.error}
      initialDesk={desk.success ? desk.data : null}
      initialDeskError={desk.success ? null : desk.error}
      timeZone={timeZone}
    />
  )
}

export default ServiceAdvisorPage
