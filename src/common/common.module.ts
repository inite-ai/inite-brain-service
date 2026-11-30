import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { DebugTraceInterceptor, TraceBufferService } from './debug-trace';
import { ActivityTrackerService } from './activity-tracker.service';
import { InFlightInterceptor } from './in-flight.interceptor';
import { SurrealThrottlerStorage } from './surreal-throttler.storage';

@Global()
@Module({
  providers: [
    TraceBufferService,
    { provide: APP_INTERCEPTOR, useClass: DebugTraceInterceptor },
    ActivityTrackerService,
    { provide: APP_INTERCEPTOR, useClass: InFlightInterceptor },
    // Replica-shared rate-limit buckets; AppModule hands it to ThrottlerModule.
    SurrealThrottlerStorage,
  ],
  exports: [TraceBufferService, ActivityTrackerService, SurrealThrottlerStorage],
})
export class CommonModule {}
