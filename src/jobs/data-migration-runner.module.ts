import { Module } from '@nestjs/common';
import { DataMigrationsModule } from '../db/data-migrations/data-migrations.module';
import { DataMigrationRunnerService } from './data-migration-runner.service';

/**
 * The `data_migrations` background job. The migrations themselves stay in
 * db/ (DataMigrationsModule provides DATA_MIGRATIONS); the runner that
 * schedules them through the job queue and reads the tenant roster sits
 * here, because db/ ranks below auth/ and jobs/ (#1002).
 */
@Module({
  imports: [DataMigrationsModule],
  providers: [DataMigrationRunnerService],
  exports: [DataMigrationRunnerService],
})
export class DataMigrationRunnerModule {}
