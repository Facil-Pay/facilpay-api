import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, UnrecoverableError } from 'bullmq';
import { HostKeyMismatchError } from './destinations/sftp.uploader';
import {
  REPORT_DELIVERY_QUEUE,
  ReportDeliveryJob,
  ReportDeliveryService,
} from './report-delivery.service';

@Processor(REPORT_DELIVERY_QUEUE)
export class ReportDeliveryProcessor extends WorkerHost {
  constructor(private readonly deliveries: ReportDeliveryService) {
    super();
  }

  async process(job: Job<ReportDeliveryJob>): Promise<void> {
    try {
      await this.deliveries.deliver(job.data);
    } catch (error) {
      const attempt = job.attemptsMade + 1;
      const unrecoverable = error instanceof HostKeyMismatchError;
      const final = unrecoverable || attempt >= (job.opts.attempts ?? 1);
      await this.deliveries.recordFailure(job.data, error, attempt, final);
      if (unrecoverable) throw new UnrecoverableError(error.message);
      throw error; // BullMQ schedules the retry.
    }
  }
}
