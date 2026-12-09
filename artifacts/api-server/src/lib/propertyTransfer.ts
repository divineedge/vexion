export interface TransferJobInput {
  id: number;
  status: string;
  completedAt: Date | null;
  scheduledAt: Date;
  serviceId: number | null;
  serviceName: string | null;
  title: string;
}

export interface PropertyServiceLogDraft {
  sourceJobId: number;
  serviceId: number | null;
  serviceName: string;
  performedAt: Date;
}

/** Completed visits are also stored as property service dates. The job row stays on the property. */
export function completedServiceLogDrafts(jobs: TransferJobInput[]): PropertyServiceLogDraft[] {
  const logs: PropertyServiceLogDraft[] = [];
  for (const job of jobs) {
    const completed = job.status === "completed" || job.completedAt != null;
    if (!completed) continue;
    const serviceName = (job.serviceName || job.title || "Service").trim() || "Service";
    logs.push({
      sourceJobId: job.id,
      serviceId: job.serviceId,
      serviceName,
      performedAt: job.completedAt ?? job.scheduledAt,
    });
  }
  return logs;
}
